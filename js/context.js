/* =====================================================================
   Context Engine Middleware (клиентский конвейер сборки контекста):
   1. Быстрый эвристический подсчёт токенов (кириллица ~2.2, латиница ~4.0 симв/токен)
   2. Изоляция контекста для Decision-роутера (саммари + 2–3 реплики + текущий запрос)
   3. Паттерн «Ссылки вместо контента» (Artifact Pointers + On-Demand загрузка документов)
   4. Строгий 4-блочный порядок для Prompt Caching (cache_control: { type: "ephemeral" })
   5. Триггер фоновой суммаризации и подбор альтернативной дешёвой/бесплатной модели
   6. Базовое логирование размера контекста и экономии токенов
   ===================================================================== */
(function (root) {
  "use strict";

  const SLIDING_WINDOW_MAX = 8;
  const SLIDING_WINDOW_MIN = 6;
  const WINDOW_TOKEN_BUDGET = 6000;
  const SUMMARIZE_TOKEN_THRESHOLD = 4500;
  const SUMMARIZE_MSG_THRESHOLD = 12;
  const ROUTER_RECENT_MSGS = 3;
  const EPHEMERAL_MAX_DOCS = 2;
  const EPHEMERAL_DOC_TOTAL_CHARS = 24000;

  const THINK_BLOCK_RE = /<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>/gi;
  const DATA_URL_RE = /data:[a-z0-9.+\/-]{3,40};base64,[A-Za-z0-9+\/=\r\n]{80,}/gi;
  const RAW_B64_RE = /[A-Za-z0-9+\/=]{260,}/g;
  const SEARCH_BLOCK_RE = /\[Актуальные результаты поиска[^\]]*\][\s\S]*?(?=\n\n\[Инструкция|\n\n|$)/gi;
  const SEARCH_INST_RE = /\[Инструкция:\s*опирайся на эти актуальные факты[^\]]*\]/gi;
  const TOOL_JSON_RE = /\{\s*"(?:tool_calls?|function_call|tool_use|tool_result|results|citations)"\s*:[\s\S]{350,}?\}/gi;
  const HTML_DUMP_RE = /(?:<!doctype\s+html|<html[\s>])[\s\S]{400,}/gi;
  const LARGE_JSON_RE = /(?:\{[\s\S]{1400,}\}|\[[\s\S]{1400,}\])/g;

  const DYN_TIME_LINE_RE = /^(?:текущее\s+время|время|current\s+time|timestamp|дата\s+и\s+время)\s*[:—-].*$/gim;
  const ISO_SEC_RE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
  const HMS_TIME_RE = /\b\d{2}:\d{2}:\d{2}\b/g;

  const ARTIFACT_EDIT_RE = /(?:в\s+(?:этом\s+|последнем\s+|созданном\s+|сгенерированном\s+)?(?:документ|договор|заявлен|жалоб|претензи|отч[её]т|файл|акт|резюме|текст)|(?:этот|последний|данный)\s+(?:документ|договор|заявлен|жалоб|претензи|отч[её]т|файл|акт|резюме)|исправь|поправь|отредактируй|измени|добавь|убери|перепиши|замени|дополни|сократи|проверь|проанализируй|объясни|цитируй|переведи|пункт\s*\d|раздел\s*\d|абзац\s*\d|шапк[аеу]|подпис[ьи]|реквизит|что\s+(?:там\s+)?написано|edit\s+(?:the\s+)?doc|change\s+section|in\s+the\s+document|update\s+the\s+(?:file|doc|contract|report))/i;
  const FILE_HINT_RE = /(?:файл|вложени|прикрепл|pdf|docx|txt|таблиц|csv|презентац|архив|скриншот)/i;
  const SLOW_MODEL_RE = /(?:deepseek-r1|\bqwq\b|thinking|reasoner|(^|\/)(?:o1|o3|o4)(?:$|-|:)|-r1(?:$|-|:))/i;
  const NON_TEXT_MODEL_RE = /fish-audio|whisper|transcribe|(^|[\/:-])(tts|dall-e|gpt-image|imagen|flux|sdxl|stable-diffusion|recraft|ideogram|seedream|riverflow|embed|rerank|moderation|guard)|-image(-|$|:)|image-preview|image-generation|decision/i;

  function estimateTextTokens(text) {
    const s = typeof text === "string" ? text : String(text || "");
    const len = s.length;
    if (!len) return 0;
    let tok = 0;
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x0400 && c <= 0x052f) {
        tok += 1 / 2.2;
      } else if (c > 0x2e7f) {
        tok += 0.85;
      } else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)) {
        tok += 0.25;
      } else if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        tok += 0.22;
      } else {
        tok += 0.35;
      }
    }
    return Math.ceil(tok);
  }

  function estimateMessagesTokens(messages, systemText) {
    let total = 0;
    if (systemText) {
      if (Array.isArray(systemText)) {
        systemText.forEach(b => {
          const t = typeof b === "string" ? b : (b && b.text) || "";
          if (t) total += estimateTextTokens(t) + 2;
        });
      } else {
        total += estimateTextTokens(String(systemText)) + 4;
      }
    }
    const list = Array.isArray(messages) ? messages : [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m) continue;
      total += 4; // роль и разделители сообщения
      if (typeof m.content === "string") total += estimateTextTokens(m.content);
      else if (typeof m.text === "string") total += estimateTextTokens(m.text);
      else if (Array.isArray(m.content)) {
        for (let j = 0; j < m.content.length; j++) {
          const part = m.content[j];
          if (part && typeof part.text === "string") total += estimateTextTokens(part.text);
          else if (part && (part.type === "image" || part.type === "image_url")) total += 850;
        }
      }
    }
    return total + (list.length ? 3 : 0);
  }

  function sanitizeStaticSystemPrompt(text) {
    let s = typeof text === "string" ? text : String(text || "");
    if (!s.trim()) return "";
    // Убираем динамические отметки времени до секунд, чтобы не сбрасывать Prompt Cache
    s = s.replace(DYN_TIME_LINE_RE, "");
    s = s.replace(ISO_SEC_RE, (m) => m.slice(0, 10));
    s = s.replace(HMS_TIME_RE, "");
    s = s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return s;
  }

  function sanitizeHistoryText(text, opts) {
    opts = opts || {};
    let s = typeof text === "string" ? text : String(text || "");
    if (!s) return "";
    s = s.replace(THINK_BLOCK_RE, " ");
    s = s.replace(SEARCH_BLOCK_RE, " ");
    s = s.replace(SEARCH_INST_RE, " ");
    s = s.replace(DATA_URL_RE, " [изображение] ");
    s = s.replace(RAW_B64_RE, " [данные] ");
    s = s.replace(TOOL_JSON_RE, " [устаревший ответ инструмента скрыт] ");
    s = s.replace(HTML_DUMP_RE, " [HTML-дамп скрыт] ");
    if (opts.stripCode) {
      s = s.replace(/```[\w+#.-]*\s*\n?[\s\S]*?```/g, (full) => (full.length > 260 ? " [фрагмент кода] " : full));
    }
    if (opts.compactJson !== false) {
      s = s.replace(LARGE_JSON_RE, (full) => {
        if (/"[\w.-]+"\s*:/.test(full)) return " [крупный JSON-объект скрыт] ";
        return full;
      });
    }
    s = s.replace(/\r\n?/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (opts.maxLen && opts.maxLen > 0 && s.length > opts.maxLen) {
      s = s.slice(0, opts.maxLen - 1).trimEnd() + "…";
    }
    return s;
  }

  function getDocRefFromMsg(m) {
    if (!m || typeof m !== "object") return null;
    if (m.docRef && typeof m.docRef === "object") {
      return {
        id: String(m.docRef.id || "doc"),
        title: String(m.docRef.title || "Документ"),
        summary: String(m.docRef.summary || m.content || "").replace(/\s+/g, " ").trim(),
        ext: String(m.docRef.ext || "docx"),
        fileId: String(m.docRef.fileId || "")
      };
    }
    if (m.docData && typeof m.docData === "object") {
      return {
        id: String(m.docData.id || "legacy"),
        title: String(m.docData.title || "Документ"),
        summary: String(m.docData.summary || m.content || "").replace(/\s+/g, " ").trim(),
        ext: String(m.docData.format || "docx"),
        fileId: ""
      };
    }
    return null;
  }

  function formatDocPointer(docRef) {
    if (!docRef) return "";
    const title = String(docRef.title || "Документ").replace(/["\n\r]/g, " ").trim().slice(0, 120);
    const id = String(docRef.id || "unknown").trim().slice(0, 80);
    let sum = String(docRef.summary || "").replace(/\s+/g, " ").trim();
    if (sum.length > 260) sum = sum.slice(0, 259).trimEnd() + "…";
    return '[System: Сгенерирован документ "' + title + '" (ID: ' + id + ').' + (sum ? ' Краткое содержание: ' + sum : '') + ']';
  }

  function formatImagePointer(m) {
    const files = Array.isArray(m && m.files) ? m.files : [];
    const imgFile = files.find(f => f && (f.kind === "image" || /^image\//.test(String(f.type || ""))));
    const meta = m && m.imgMeta && typeof m.imgMeta === "object" ? m.imgMeta : {};
    const id = String(meta.attId || (imgFile && imgFile.id) || "img").trim().slice(0, 80);
    const prompt = sanitizeHistoryText(meta.prompt || "", { maxLen: 220, stripCode: true });
    const urlPart = (meta.url && /^https?:\/\//i.test(meta.url)) ? (" URL: " + meta.url.slice(0, 160)) : "";
    const modelPart = meta.model ? (" Модель: " + String(meta.model).slice(0, 60)) : "";
    return '[System: Сгенерировано изображение (ID: ' + id + ').' + (prompt ? ' Промпт: "' + prompt + '".' : '') + urlPart + modelPart + ']';
  }

  function messageToHistoryText(m, opts) {
    if (!m || typeof m !== "object") return "";
    const docRef = getDocRefFromMsg(m);
    if (m.role === "assistant" && docRef) {
      return formatDocPointer(docRef);
    }
    const files = Array.isArray(m.files) ? m.files : [];
    const hasImgFile = files.some(f => f && (f.kind === "image" || /^image\//.test(String(f.type || ""))));
    if (m.role === "assistant" && (hasImgFile || (m.imgMeta && m.imgMeta.prompt))) {
      const ptr = formatImagePointer(m);
      const extra = sanitizeHistoryText(m.content || "", { maxLen: (opts && opts.maxLen) || 260, stripCode: true });
      return extra ? (ptr + " " + extra) : ptr;
    }
    let txt = sanitizeHistoryText(m.content || "", opts);
    if (!txt && m.role === "assistant" && files.length) {
      txt = "Пользователю отправлен файл: " + files.map(f => f.name || "file").join(", ") + ".";
    }
    return txt;
  }

  /* Изолированный контекст для Decision-роутера: краткое саммари + последние 2–3 реплики + текущий запрос */
  function buildRouterContext(chat, currentText) {
    const rawSummary = chat && typeof chat.summary === "string" ? chat.summary : "";
    const summary = sanitizeHistoryText(rawSummary, { maxLen: 420, stripCode: true });
    const allMsgs = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
    // Исключаем пустой placeholder ассистента и само текущее последнее сообщение пользователя
    const prior = [];
    for (let i = 0; i < allMsgs.length; i++) {
      const m = allMsgs[i];
      if (!m) continue;
      if (i === allMsgs.length - 1 && m.role === "user") continue;
      if (i === allMsgs.length - 1 && m.role === "assistant" && !m.content && !(m.files && m.files.length) && !m.docRef) continue;
      if (!m.content && !(m.files && m.files.length) && !m.docRef && !m.docData && !(m.attachments && m.attachments.length)) continue;
      prior.push(m);
    }
    // Если последний элемент prior — текущее user сообщение (когда placeholder уже добавлен)
    const cleanCurrent = String(currentText || "").trim();
    if (prior.length && prior[prior.length - 1].role === "user" && String(prior[prior.length - 1].content || "").trim() === cleanCurrent) {
      prior.pop();
    }

    const recent = [];
    for (let i = Math.max(0, prior.length - ROUTER_RECENT_MSGS); i < prior.length; i++) {
      const m = prior[i];
      let content = messageToHistoryText(m, { maxLen: 260, stripCode: true });
      if (!content && Array.isArray(m.attachments) && m.attachments.length) {
        content = "[Прикреплён файл: " + m.attachments.map(a => a.name || "file").join(", ") + "]";
      }
      if (!content) continue;
      recent.push({ role: m.role === "assistant" ? "assistant" : "user", content: content });
    }
    const current_text = sanitizeHistoryText(cleanCurrent, { maxLen: 900, stripCode: true });
    const est_tokens = estimateTextTokens(summary) + estimateMessagesTokens(recent) + estimateTextTokens(current_text);
    return {
      summary: summary,
      recent_messages: recent,
      current_text: current_text,
      est_tokens: est_tokens
    };
  }

  /* Определяет, нужно ли подгружать полный текст сгенерированного документа или старого файла в Блок 4 (on-demand) */
  function detectReferencedArtifacts(currentText, priorMessages) {
    const q = String(currentText || "").trim();
    if (!q || !Array.isArray(priorMessages) || !priorMessages.length) return [];
    const qLow = q.toLowerCase();
    const isEditOrFollowup = ARTIFACT_EDIT_RE.test(q);
    const mentionsFile = FILE_HINT_RE.test(q);
    const hits = [];
    const seenIds = new Set();

    const pushHit = (item) => {
      if (!item || !item.id || seenIds.has(item.id) || hits.length >= EPHEMERAL_MAX_DOCS) return;
      seenIds.add(item.id);
      hits.push(item);
    };

    const titleTokens = (s) => String(s || "").toLowerCase().replace(/[^а-яёa-z0-9]+/gi, " ").split(" ").filter(w => w.length >= 4);

    // 1. Явное совпадение по ID или названию документа / файла
    for (let i = priorMessages.length - 1; i >= 0 && hits.length < EPHEMERAL_MAX_DOCS; i--) {
      const m = priorMessages[i];
      if (!m) continue;
      const docRef = getDocRefFromMsg(m);
      if (docRef) {
        const idLow = String(docRef.id || "").toLowerCase();
        const tToks = titleTokens(docRef.title);
        const idMatch = idLow.length >= 6 && qLow.indexOf(idLow) >= 0;
        const titleMatch = tToks.some(t => qLow.indexOf(t.slice(0, Math.min(t.length, 6))) >= 0);
        if (idMatch || (titleMatch && (isEditOrFollowup || q.length > 14))) {
          pushHit({ kind: "doc", id: docRef.id, title: docRef.title, docData: m.docData || null, fileId: docRef.fileId || "" });
        }
      }
      if (mentionsFile && Array.isArray(m.attachments)) {
        for (let j = m.attachments.length - 1; j >= 0 && hits.length < EPHEMERAL_MAX_DOCS; j--) {
          const a = m.attachments[j];
          if (!a || !a.id || a.kind === "image") continue;
          const nmLow = String(a.name || "").toLowerCase();
          const base = nmLow.replace(/\.[^.]+$/, "");
          if (base.length >= 3 && qLow.indexOf(base) >= 0) {
            pushHit({ kind: "att", id: a.id, title: a.name || "Файл", att: a });
          }
        }
      }
    }

    // 2. Общая просьба отредактировать / задать вопрос по последнему документу
    if (!hits.length && isEditOrFollowup) {
      for (let i = priorMessages.length - 1; i >= 0; i--) {
        const m = priorMessages[i];
        if (!m) continue;
        const docRef = getDocRefFromMsg(m);
        if (docRef) {
          pushHit({ kind: "doc", id: docRef.id, title: docRef.title, docData: m.docData || null, fileId: docRef.fileId || "" });
          break;
        }
      }
    }
    // 3. Общая просьба про прошлый файл, если документов не было
    if (!hits.length && mentionsFile && isEditOrFollowup) {
      for (let i = priorMessages.length - 1; i >= 0; i--) {
        const m = priorMessages[i];
        if (!m || !Array.isArray(m.attachments)) continue;
        const textAtt = m.attachments.find(a => a && a.id && a.kind !== "image");
        if (textAtt) {
          pushHit({ kind: "att", id: textAtt.id, title: textAtt.name || "Файл", att: textAtt });
          break;
        }
      }
    }
    return hits;
  }

  function supportsPromptCaching(providerId, providerType, model) {
    if (providerType === "anthropic") return true;
    const pid = String(providerId || "").toLowerCase();
    const m = String(model || "").toLowerCase();
    if (pid === "openrouter" && (/^anthropic\//.test(m) || /^google\/gemini-(?:2\.5|3)/.test(m))) {
      return true;
    }
    return false;
  }

  /* Главный 4-блочный конвейер сборки контекста (Context Builder Middleware) */
  function buildModelContext(opts) {
    opts = opts || {};
    const rawMessages = Array.isArray(opts.rawMessages) ? opts.rawMessages : [];
    const currentUserMsg = opts.currentUserMsg || null;
    const block1 = sanitizeStaticSystemPrompt(opts.staticSystem || "");

    // Блок 2: долгосрочная память + rolling summary + кросс-чат контекст (строго после Блока 1)
    const chatSummary = sanitizeHistoryText(opts.chatSummary || "", { maxLen: 1200, stripCode: false });
    const sumBlk = chatSummary ? ("[Краткое резюме предыдущей части диалога:]\n" + chatSummary) : "";
    const memBlk = String(opts.memoryPrompt || "").trim();
    const pastBlk = String(opts.pastContext || "").trim();
    const block2 = [memBlk, sumBlk, pastBlk].filter(Boolean).join("\n\n").trim();

    // Оценка «сырого» размера ДО оптимизации (для метрик экономии)
    const rawFullMsgs = rawMessages.map(m => ({
      role: m.role,
      content: m.docData ? (String(m.content || "") + "\n" + JSON.stringify(m.docData)) : String(m.content || "")
    }));
    const rawSearch = String(opts.searchContext || "");
    const rawEstTokens = estimateMessagesTokens(rawFullMsgs, [opts.staticSystem || "", memBlk, pastBlk].filter(Boolean).join("\n\n")) + estimateTextTokens(rawSearch);

    // Блок 3: скользящее окно (6–8 сообщений) после summaryCovered + санитайзер
    const nonEmpty = rawMessages.filter(m => m && (m.content || (m.attachments && m.attachments.length) || (m.files && m.files.length) || m.docRef || m.docData));
    let startIdx = 0;
    const covered = Math.max(0, Number(opts.summaryCovered) || 0);
    if (chatSummary && covered > 0 && nonEmpty.length > SLIDING_WINDOW_MIN) {
      startIdx = Math.min(covered, Math.max(0, nonEmpty.length - SLIDING_WINDOW_MIN));
    }
    let slice = nonEmpty.slice(startIdx);
    if (slice.length > SLIDING_WINDOW_MAX) {
      slice = slice.slice(slice.length - SLIDING_WINDOW_MAX);
    }

    const lastAttSet = opts.lastAttSet || new Set((currentUserMsg && currentUserMsg.attachments) || []);
    const buildWindowPairs = (arr) => {
      const out = [];
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        const isCurrent = (m === currentUserMsg) || (i === arr.length - 1 && m.role === "user");
        const atts = Array.isArray(m.attachments) ? m.attachments : [];
        let txt = isCurrent
          ? String(m.content || "").trim()
          : messageToHistoryText(m, { compactJson: true });
        if (!txt && !atts.length) continue;
        // Для старых сообщений не передаём повторно тяжёлые вложения (только указатели)
        let keptAtts = undefined;
        if (isCurrent && atts.length) {
          keptAtts = atts.slice();
        } else if (!isCurrent && atts.length) {
          const ptrs = atts.map(a => '[System: Ранее прикреплён файл "' + String(a.name || "file").slice(0, 80) + '" (ID: ' + String(a.id || "") + ')]');
          txt = (txt ? (txt + "\n") : "") + ptrs.join("\n");
        }
        const prev = out.length ? out[out.length - 1] : null;
        if (prev && prev.role === m.role) {
          if (txt) prev.content = prev.content ? (prev.content + "\n\n" + txt) : txt;
          if (keptAtts && keptAtts.length) prev.attachments = (prev.attachments || []).concat(keptAtts);
          if (isCurrent) prev.isCurrent = true;
        } else {
          out.push({
            role: m.role === "assistant" ? "assistant" : "user",
            content: txt,
            attachments: keptAtts,
            lastAttSet: lastAttSet,
            isHistorical: !isCurrent,
            isCurrent: isCurrent
          });
        }
      }
      while (out.length && out[0].role !== "user") out.shift();
      if (!out.length && currentUserMsg) {
        out.push({
          role: "user",
          content: String(currentUserMsg.content || "").trim() || "…",
          attachments: (currentUserMsg.attachments && currentUserMsg.attachments.length) ? currentUserMsg.attachments.slice() : undefined,
          lastAttSet: lastAttSet,
          isHistorical: false,
          isCurrent: true
        });
      }
      return out;
    };

    let windowMessages = buildWindowPairs(slice);
    const budget = Math.max(2000, Math.min(Number(opts.windowTokenBudget) || WINDOW_TOKEN_BUDGET, 16000));
    while (estimateMessagesTokens(windowMessages) > budget && slice.length > SLIDING_WINDOW_MIN) {
      slice.shift();
      windowMessages = buildWindowPairs(slice);
    }
    while (estimateMessagesTokens(windowMessages) > budget && slice.length > 2) {
      slice.shift();
      windowMessages = buildWindowPairs(slice);
    }

    // Блок 4: эфемерный контекст текущего шага (не сохраняется в историю)
    const ephParts = [];
    const ephDocs = Array.isArray(opts.ephemeralDocs) ? opts.ephemeralDocs : [];
    let usedDocChars = 0;
    let ephDocsUsed = 0;
    for (let i = 0; i < ephDocs.length && usedDocChars < EPHEMERAL_DOC_TOTAL_CHARS; i++) {
      const d = ephDocs[i];
      if (!d || !d.text) continue;
      const rem = EPHEMERAL_DOC_TOTAL_CHARS - usedDocChars;
      const body = d.text.length > rem ? (d.text.slice(0, rem - 1).trimEnd() + "…") : d.text;
      ephParts.push(
        '<document id="' + String(d.id || "").replace(/"/g, "'") + '" title="' + String(d.title || "Документ").replace(/"/g, "'") + '">\n' +
        body +
        '\n</document>'
      );
      usedDocChars += body.length;
      ephDocsUsed++;
    }
    if (rawSearch.trim()) {
      ephParts.push(rawSearch.trim());
    }
    const ephemeralSuffix = ephParts.join("\n\n").trim();

    const block1Tokens = estimateTextTokens(block1);
    const block2Tokens = estimateTextTokens(block2);
    const windowTokens = estimateMessagesTokens(windowMessages);
    const ephemeralTokens = estimateTextTokens(ephemeralSuffix);
    const builtEstTokens = block1Tokens + block2Tokens + windowTokens + ephemeralTokens;
    const savedEstTokens = Math.max(0, rawEstTokens - builtEstTokens);
    const cacheControlEnabled = !opts.noCacheControl && Boolean(block1) && supportsPromptCaching(opts.providerId, opts.providerType, opts.model);

    return {
      block1: block1,
      block2: block2,
      windowMessages: windowMessages,
      ephemeralSuffix: ephemeralSuffix,
      cacheControlEnabled: cacheControlEnabled,
      stats: {
        rawEstTokens: rawEstTokens,
        builtEstTokens: builtEstTokens,
        savedEstTokens: savedEstTokens,
        savedPct: rawEstTokens > 0 ? Math.round((savedEstTokens / rawEstTokens) * 100) : 0,
        rawMsgCount: nonEmpty.length,
        windowMsgCount: windowMessages.length,
        summaryUsed: Boolean(chatSummary),
        cacheControlEnabled: cacheControlEnabled,
        ephemeralDocsCount: ephDocsUsed,
        ephemeralSearchChars: rawSearch.trim().length,
        block1Tokens: block1Tokens,
        block2Tokens: block2Tokens,
        windowTokens: windowTokens,
        ephemeralTokens: ephemeralTokens
      }
    };
  }

  /* Адаптер системных блоков (с поддержкой cache_control: { type: "ephemeral" }) под формат провайдера */
  function formatProviderPayload(opts) {
    opts = opts || {};
    const built = opts.builtCtx || { block1: "", block2: "" };
    const b1 = built.block1 || "";
    const b2 = built.block2 || "";
    const combined = [b1, b2].filter(Boolean).join("\n\n").trim();
    const useCache = !opts.noCacheControl && Boolean(b1) && supportsPromptCaching(opts.providerId, opts.providerType, opts.model);
    const msgs = Array.isArray(opts.wireMessages) ? opts.wireMessages : [];

    if (opts.providerType === "anthropic") {
      let systemVal = null;
      if (useCache) {
        systemVal = [{ type: "text", text: b1, cache_control: { type: "ephemeral" } }];
        if (b2) systemVal.push({ type: "text", text: b2 });
      } else if (combined) {
        systemVal = combined;
      }
      return { system: systemVal, messages: msgs, cacheControlApplied: useCache };
    }

    if (opts.providerType === "gemini") {
      const parts = [];
      if (b1) parts.push({ text: b1 });
      if (b2) parts.push({ text: b2 });
      return { systemInstruction: parts.length ? { parts: parts } : null, messages: msgs, cacheControlApplied: false };
    }

    // OpenAI-compatible (OpenRouter, OpenAI, DeepSeek, Groq, xAI, Mistral, Custom)
    if (!combined) return { messages: msgs, cacheControlApplied: false };
    if (opts.foldSystem && msgs.length) {
      const first = msgs[0];
      const folded = typeof first.content === "string"
        ? { role: first.role, content: combined + "\n\n" + first.content }
        : { role: first.role, content: [{ type: "text", text: combined }].concat(first.content) };
      return { messages: [folded].concat(msgs.slice(1)), cacheControlApplied: false };
    }
    if (useCache) {
      const sysBlocks = [{ type: "text", text: b1, cache_control: { type: "ephemeral" } }];
      if (b2) sysBlocks.push({ type: "text", text: b2 });
      return { messages: [{ role: "system", content: sysBlocks }].concat(msgs), cacheControlApplied: true };
    }
    return { messages: [{ role: "system", content: combined }].concat(msgs), cacheControlApplied: false };
  }

  /* Проверка порога фоновой суммаризации: >= 4500 токенов в активном окне ИЛИ > 12 сообщений */
  function shouldTriggerSummary(chat) {
    if (!chat || !Array.isArray(chat.messages)) {
      return { needed: false, reason: "", activeMsgs: 0, activeTokens: 0, prevCovered: 0, targetCovered: 0 };
    }
    const msgs = chat.messages.filter(m => m && (m.content || (m.files && m.files.length) || m.docRef || m.docData));
    const prevCovered = Math.max(0, Number(chat.summaryCovered) || 0);
    const active = msgs.slice(prevCovered);
    const activeTokens = estimateMessagesTokens(active.map(m => ({ role: m.role, content: messageToHistoryText(m, { compactJson: true }) })));
    const targetCovered = Math.max(0, msgs.length - SLIDING_WINDOW_MAX);
    const overTokens = activeTokens >= SUMMARIZE_TOKEN_THRESHOLD;
    const overMsgs = active.length > SUMMARIZE_MSG_THRESHOLD;
    const needed = (overTokens || overMsgs) && msgs.length > SLIDING_WINDOW_MAX && targetCovered > prevCovered;
    return {
      needed: needed,
      reason: overTokens ? "tokens" : (overMsgs ? "messages" : ""),
      activeMsgs: active.length,
      activeTokens: activeTokens,
      prevCovered: prevCovered,
      targetCovered: targetCovered
    };
  }

  /* Подбирает быструю дешёвую/бесплатную модель для фоновой суммаризации, строго ОТЛИЧНУЮ от текущей модели ответа */
  function pickBackgroundSummaryModel(excludeSpec) {
    const exParts = String(excludeSpec || "").split("|");
    const exModel = (exParts.length > 1 ? exParts.slice(1).join("|") : exParts[0]).trim().toLowerCase();
    const candidates = [];

    if (typeof PROVIDERS !== "undefined" && typeof isAvail === "function" && typeof getModels === "function") {
      PROVIDERS.forEach(pr => {
        if (!pr || pr.audioOnly || pr.searchOnly || !isAvail(pr.id)) return;
        const ms = getModels(pr.id);
        if (!Array.isArray(ms)) return;
        const isMg = pr.id === "managed";
        const isAdm = typeof isAdminServerProv === "function" && isAdminServerProv(pr.id);
        ms.forEach(m => {
          if (!m || m === "auto" || NON_TEXT_MODEL_RE.test(m) || SLOW_MODEL_RE.test(m)) return;
          if (exModel && m.toLowerCase() === exModel) return;
          let score = 50;
          if (m === "openrouter/free") score = 5;
          else if (/:free$/i.test(m)) score = 10;
          else if (pr.id === "groq") score = 15;
          else if (/flash-lite|nano|mini|haiku|small/i.test(m)) score = 20;
          else if (/flash|deepseek-chat/i.test(m)) score = 28;
          candidates.push({
            pid: pr.id,
            model: m,
            isByok: !isMg && !isAdm,
            spec: pr.id + "|" + m,
            score: score
          });
        });
      });
    }

    candidates.sort((a, b) => a.score - b.score);
    const byokCandidate = candidates.find(c => c.isByok) || null;
    const preferredCloudModels = candidates.slice(0, 5).map(c => c.spec);
    if (exModel !== "openrouter/free" && preferredCloudModels.indexOf("openrouter|openrouter/free") < 0) {
      preferredCloudModels.push("openrouter|openrouter/free");
    }
    return {
      byokCandidate: byokCandidate,
      preferredCloudModels: preferredCloudModels
    };
  }

  function logContextMetrics(tag, info) {
    try {
      if (typeof console !== "undefined" && typeof console.info === "function") {
        console.info("[ContextOpt] " + tag, info);
      }
    } catch (e) {}
  }

  const PROJ_CTX_MAX_TOKENS = 8000;
  const SEARCH_STOP_WORDS = new Set([
    "что", "это", "как", "где", "когда", "почему", "зачем", "какой", "какая", "какие",
    "который", "которая", "которые", "меня", "мне", "мной", "мой", "моя", "моё", "мои",
    "тебя", "тебе", "твой", "твоя", "твое", "наш", "наша", "наши", "ваш", "ваша", "ваши",
    "или", "для", "про", "при", "под", "над", "без", "уже", "еще", "ещё", "тоже", "так",
    "вот", "тут", "там", "если", "чтобы", "было", "будет", "быть", "есть", "нет", "очень",
    "просто", "нужно", "надо", "можно", "хочу", "могу", "давай", "пожалуйста", "спасибо",
    "расскажи", "подскажи", "скажи", "помоги", "сделай", "покажи", "напиши", "найди",
    "the", "and", "for", "that", "this", "with", "from", "have", "has", "had", "not", "but",
    "you", "your", "are", "was", "were", "can", "will", "would", "could", "should", "about",
    "into", "just", "like", "what", "when", "where", "which", "who", "how", "why", "tell", "help"
  ]);

  function tokenizeForSearch(text) {
    const s = String(text || "").toLowerCase();
    const out = new Set();
    const raw = s.replace(/[^а-яёa-z0-9._-]+/gi, " ").split(" ");
    for (let i = 0; i < raw.length; i++) {
      const w = raw[i];
      if (!w) continue;
      const clean = w.replace(/^[._-]+|[._-]+$/g, "");
      if (!clean) continue;
      if (/^\d{2,}$/.test(clean)) {
        out.add(clean);
        continue;
      }
      if (clean.length < 3 || SEARCH_STOP_WORDS.has(clean)) continue;
      if (/[._-]/.test(clean) && clean.length >= 4) {
        out.add(clean);
        const parts = clean.split(/[._-]+/);
        for (let j = 0; j < parts.length; j++) {
          const p = parts[j];
          if (p.length >= 3 && !SEARCH_STOP_WORDS.has(p)) {
            out.add(p.length >= 6 ? p.slice(0, 5) : p);
          }
        }
        continue;
      }
      out.add(clean.length >= 6 ? clean.slice(0, 5) : clean);
    }
    return out;
  }

  function textOverlapRatio(a, b) {
    const ta = a instanceof Set ? a : tokenizeForSearch(a);
    const tb = b instanceof Set ? b : tokenizeForSearch(b);
    if (!ta.size || !tb.size) return 0;
    let inter = 0;
    ta.forEach(t => { if (tb.has(t)) inter++; });
    return inter / Math.min(ta.size, tb.size);
  }

  root.ContextEngine = {
    SLIDING_WINDOW_MIN,
    SLIDING_WINDOW_MAX,
    WINDOW_TOKEN_BUDGET,
    SUMMARIZE_TOKEN_THRESHOLD,
    SUMMARIZE_MSG_THRESHOLD,
    ROUTER_RECENT_MSGS,
    PROJ_CTX_MAX_TOKENS,
    estimateTextTokens,
    estimateMessagesTokens,
    tokenizeForSearch,
    textOverlapRatio,
    sanitizeStaticSystemPrompt,
    sanitizeHistoryText,
    getDocRefFromMsg,
    formatDocPointer,
    formatImagePointer,
    messageToHistoryText,
    buildRouterContext,
    detectReferencedArtifacts,
    supportsPromptCaching,
    buildModelContext,
    formatProviderPayload,
    shouldTriggerSummary,
    pickBackgroundSummaryModel,
    logContextMetrics
  };
})(typeof window !== "undefined" ? window : globalThis);
