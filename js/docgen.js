/* Генератор документов на клиенте (без внешних зависимостей):
   Поддерживаемые форматы: .docx, .pdf, .txt, .pages (Apple Pages).
   Используется после получения структурированного JSON от модели. */
(function (root) {
  "use strict";

  const DOC_FORMATS = {
    docx: { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "DOCX" },
    pdf: { ext: "pdf", mime: "application/pdf", label: "PDF" },
    txt: { ext: "txt", mime: "text/plain;charset=utf-8", label: "TXT" },
    pages: { ext: "pages", mime: "application/vnd.apple.pages", label: "Pages" }
  };

  function detectDocFormat(text) {
    const t = String(text || "").toLowerCase();
    if (/\b(\.?pages|apple\s+pages|эппл\s+пейджес)\b/.test(t)) return "pages";
    if (/\b(\.?pdf|пдф)\b/.test(t)) return "pdf";
    if (/\b(\.?txt|текстов\w*\s+файл)\b/.test(t)) return "txt";
    return "docx";
  }

  function buildDocSystemPrompt(preferredFormat) {
    const fmt = DOC_FORMATS[preferredFormat] ? preferredFormat : "docx";
    return [
      "Ты — опытный юрист и специалист по официальному делопроизводству (ГОСТ Р 7.0.97-2016).",
      "Подготовь ПОЛНОЦЕННЫЙ, юридически и стилистически безупречный официальный документ, готовый к печати и подаче сразу после подстановки личных данных.",
      "Верни ТОЛЬКО валидный JSON без markdown-разметки (без ```json), без пояснений до или после JSON.",
      "Внутри текстовых полей JSON НЕ используй markdown-символы (**, __, ##, `).",
      "Схема JSON:",
      "{",
      '  "filename": "latinskoe_imya_fayla_bez_rasshireniya",',
      '  "format": "' + fmt + '",',
      '  "header_right": [',
      '    "Кому: [должность / наименование органа или организации]",',
      '    "[адрес организации, если уместно]",',
      '    "от [ФИО заявителя]",',
      '    "адрес: [почтовый адрес]",',
      '    "тел.: [телефон], e-mail: [почта]"',
      "  ],",
      '  "city": "г. [Город] (если уместно для типа документа, иначе пустая строка)",',
      '  "date": "«___» __________ 202__ г. (или конкретная дата, если указана пользователем)",',
      '  "title": "ЗАЯВЛЕНИЕ",',
      '  "subtitle": "о ... (краткий предмет документа, если уместно)",',
      '  "sections": [',
      '    { "heading": "", "paragraphs": ["Развёрнутый абзац с изложением фактических обстоятельств, дат, сумм и сути ситуации."], "bullets": [] },',
      '    { "heading": "", "paragraphs": ["Правовое обоснование с корректными ссылками на действующие нормы законодательства РФ (если уместно для данного вида документа)."], "bullets": [] },',
      '    { "heading": "ПРОШУ:", "paragraphs": [], "bullets": ["1. Конкретное требование со сроком исполнения.", "2. Уведомить о результатах рассмотрения письменно в установленный законом срок."] }',
      "  ],",
      '  "attachments": ["1. Копия документа, подтверждающего обстоятельства (при необходимости)"],',
      '  "signature": { "role": "Заявитель", "name": "[И.О. Фамилия]", "date": "«___» __________ 202__ г." },',
      '  "summary": "Кратко (1–2 предложения) для чата: какой документ подготовлен и какие поля в [квадратных скобках] нужно заполнить перед подачей."',
      "}",
      "Обязательные требования к качеству:",
      "1. Не пиши шаблонные отписки из 2–3 коротких предложений: раскрой фактическую часть, обоснование и конкретные требования подробно, убедительно и грамотным официально-деловым языком.",
      "2. Все данные, которые указал пользователь, включи точно без искажений; недостающие реквизиты оформи единообразно в квадратных скобках [ФИО], [Дата], [Сумма].",
      "3. Ссылайся только на реально существующие нормы права (ТК РФ, ГК РФ, ЗоЗПП, ЖК РФ, КоАП РФ и т. п.) и только если уверен в номере статьи — иначе формулируй правовую позицию корректно без выдуманных номеров статей.",
      "4. Не дублируй заголовок и шапку внутри sections."
    ].join("\n");
  }

  function sanitizeFilename(name, fallback) {
    const s = String(name || "")
      .replace(/\.(docx|pdf|txt|pages)$/i, "")
      .replace(/[^\wа-яА-ЯёЁ\-\s]/g, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 48);
    return s || fallback || "document";
  }

  function cleanDocLine(s) {
    return String(s || "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^#{1,6}\s+/, "")
      .trim();
  }

  function normDocObject(obj, fallbackPrompt, forcedFormat) {
    const d = (obj && typeof obj === "object") ? obj : {};
    const fmt = DOC_FORMATS[forcedFormat] ? forcedFormat : (DOC_FORMATS[String(d.format || "").toLowerCase()] ? String(d.format).toLowerCase() : detectDocFormat(fallbackPrompt));
    const headerRight = Array.isArray(d.header_right)
      ? d.header_right.map(x => cleanDocLine(x)).filter(Boolean)
      : (typeof d.header_right === "string" ? d.header_right.split(/\n+/).map(x => cleanDocLine(x)).filter(Boolean) : []);
    let sections = [];
    if (Array.isArray(d.sections) && d.sections.length) {
      sections = d.sections.map(sec => {
        if (!sec || typeof sec !== "object") return { heading: "", paragraphs: [cleanDocLine(sec)], bullets: [] };
        const paragraphs = Array.isArray(sec.paragraphs)
          ? sec.paragraphs.map(p => cleanDocLine(p)).filter(Boolean)
          : (typeof sec.text === "string" ? sec.text.split(/\n{2,}/).map(p => cleanDocLine(p)).filter(Boolean) : []);
        const bullets = Array.isArray(sec.bullets)
          ? sec.bullets.map(b => cleanDocLine(b)).filter(Boolean)
          : [];
        return {
          heading: cleanDocLine(sec.heading || ""),
          paragraphs,
          bullets
        };
      }).filter(s => s.heading || s.paragraphs.length || s.bullets.length);
    }
    const attachments = Array.isArray(d.attachments)
      ? d.attachments.map(x => cleanDocLine(x)).filter(Boolean)
      : (typeof d.attachments === "string" ? d.attachments.split(/\n+/).map(x => cleanDocLine(x)).filter(Boolean) : []);
    const sigRaw = d.signature && typeof d.signature === "object" ? d.signature : null;
    const signature = sigRaw ? {
      role: cleanDocLine(sigRaw.role || ""),
      name: cleanDocLine(sigRaw.name || ""),
      date: cleanDocLine(sigRaw.date || "")
    } : null;

    return {
      filename: sanitizeFilename(d.filename || d.title, "document"),
      format: fmt,
      title: cleanDocLine(d.title || "ДОКУМЕНТ") || "ДОКУМЕНТ",
      subtitle: cleanDocLine(d.subtitle || ""),
      header_right: headerRight,
      city: cleanDocLine(d.city || ""),
      date: cleanDocLine(d.date || ""),
      sections,
      attachments,
      signature: signature && (signature.role || signature.name || signature.date) ? signature : null,
      summary: cleanDocLine(d.summary || "")
    };
  }

  function parseDocJson(rawText, fallbackPrompt, forcedFormat) {
    const raw = String(rawText || "").trim();
    const candidates = [raw];
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence && fence[1]) candidates.unshift(fence[1].trim());
    const i1 = raw.indexOf("{");
    const i2 = raw.lastIndexOf("}");
    if (i1 >= 0 && i2 > i1) candidates.push(raw.slice(i1, i2 + 1));

    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c);
        if (parsed && typeof parsed === "object" && (parsed.title || parsed.sections)) {
          return normDocObject(parsed, fallbackPrompt, forcedFormat);
        }
      } catch {}
    }

    // Fallback: если модель вернула обычный текст без JSON
    const lines = raw.split(/\r?\n/).map(l => cleanDocLine(l)).filter(Boolean);
    const title = lines.length ? lines[0].slice(0, 120) : "ДОКУМЕНТ";
    const body = lines.length > 1 ? lines.slice(1) : [cleanDocLine(raw || fallbackPrompt || "Документ")];
    return normDocObject({
      filename: "document",
      title,
      sections: [{ heading: "", paragraphs: body, bullets: [] }],
      summary: "Документ сформирован и готов к скачиванию."
    }, fallbackPrompt, forcedFormat);
  }

  /* ---------- UTF-8 & Minimal ZIP (Store mode, CRC32) ---------- */
  const _te = new TextEncoder();
  function utf8(str) {
    return _te.encode(String(str || ""));
  }

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(v) { return [v & 0xff, (v >>> 8) & 0xff]; }
  function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }

  function buildZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const e of entries) {
      const nameBytes = utf8(e.name);
      const dataBytes = e.data instanceof Uint8Array ? e.data : utf8(e.data);
      const crc = crc32(dataBytes);
      const len = dataBytes.length;

      const local = new Uint8Array(30 + nameBytes.length + len);
      local.set([
        0x50, 0x4b, 0x03, 0x04,
        20, 0,
        0x00, 0x08, // UTF-8 flag
        0, 0,       // store (no compression)
        0, 0, 0, 0,
        ...u32(crc),
        ...u32(len),
        ...u32(len),
        ...u16(nameBytes.length),
        0, 0
      ], 0);
      local.set(nameBytes, 30);
      local.set(dataBytes, 30 + nameBytes.length);
      localParts.push(local);

      const central = new Uint8Array(46 + nameBytes.length);
      central.set([
        0x50, 0x4b, 0x01, 0x02,
        20, 0, 20, 0,
        0x00, 0x08,
        0, 0,
        0, 0, 0, 0,
        ...u32(crc),
        ...u32(len),
        ...u32(len),
        ...u16(nameBytes.length),
        0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0,
        ...u32(offset)
      ], 0);
      central.set(nameBytes, 46);
      centralParts.push(central);
      offset += local.length;
    }

    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;

    const eocd = new Uint8Array(22);
    eocd.set([
      0x50, 0x4b, 0x05, 0x06,
      0, 0, 0, 0,
      ...u16(entries.length),
      ...u16(entries.length),
      ...u32(centralSize),
      ...u32(offset),
      0, 0
    ], 0);

    const total = offset + centralSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const l of localParts) { out.set(l, pos); pos += l.length; }
    for (const c of centralParts) { out.set(c, pos); pos += c.length; }
    out.set(eocd, pos);
    return out;
  }

  function xmlEsc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /* ---------- Чистый читаемый текст (для просмотра, копирования и .TXT) ---------- */
  function buildReadableText(docObj) {
    const doc = normDocObject(docObj, "");
    const lines = [];
    if (doc.header_right.length) {
      for (const h of doc.header_right) lines.push(h);
      lines.push("");
    }
    if (doc.city || doc.date) {
      lines.push([doc.city, doc.date].filter(Boolean).join(" — "));
      lines.push("");
    }
    lines.push(doc.title.toUpperCase());
    if (doc.subtitle) lines.push(doc.subtitle);
    lines.push("");
    for (const sec of doc.sections) {
      if (sec.heading) {
        lines.push(sec.heading);
      }
      for (const p of sec.paragraphs) {
        lines.push(p);
        lines.push("");
      }
      for (const b of sec.bullets) {
        const prefix = /^\d+[.)]\s+/.test(b) ? "" : "• ";
        lines.push(prefix + b);
      }
      if (sec.bullets.length) lines.push("");
    }
    if (doc.attachments && doc.attachments.length) {
      lines.push("Приложения:");
      for (const att of doc.attachments) {
        const prefix = /^\d+[.)]\s+/.test(att) ? "" : "• ";
        lines.push(prefix + att);
      }
      lines.push("");
    }
    if (doc.signature) {
      const sigParts = [doc.signature.role, doc.signature.name, doc.signature.date].filter(Boolean);
      if (sigParts.length) lines.push(sigParts.join("  /  "));
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function buildTxtBytes(doc) {
    return utf8(buildReadableText(doc) + "\n");
  }

  /* ---------- .DOCX (OpenXML по ГОСТ Р 7.0.97-2016: Times New Roman 14pt, поля 30/15/20/20 мм) ---------- */
  function docxPara(text, opts) {
    const o = opts || {};
    const align = o.align ? `<w:jc w:val="${o.align}"/>` : "";
    const spBefore = o.before != null ? ` w:before="${o.before}"` : "";
    const spAfter = o.after != null ? ` w:after="${o.after}"` : ' w:after="120"';
    const line = ` w:line="${o.line || 276}" w:lineRule="auto"`;
    const ind = o.indentLeft ? `<w:ind w:left="${o.indentLeft}"/>` : (o.firstLine ? `<w:ind w:firstLine="${o.firstLine}"/>` : "");
    const pPr = `<w:pPr>${align}<w:spacing${spBefore}${spAfter}${line}/>${ind}</w:pPr>`;
    const sz = o.size || 28; // 14pt = 28 half-points
    const bold = o.bold ? "<w:b/>" : "";
    const color = o.color ? `<w:color w:val="${o.color}"/>` : "";
    const rPr = `<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${bold}${color}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
    return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
  }

  function buildDocxBytes(docObj) {
    const doc = normDocObject(docObj, "");
    const body = [];
    if (doc.header_right.length) {
      for (const h of doc.header_right) {
        body.push(docxPara(h, { align: "right", indentLeft: 4536, after: 40, size: 26, line: 240 }));
      }
      body.push(docxPara("", { after: 200 }));
    }
    if (doc.city || doc.date) {
      body.push(docxPara([doc.city, doc.date].filter(Boolean).join("    "), { align: "left", after: 200, size: 26, color: "333333" }));
    }
    body.push(docxPara(doc.title, { align: "center", bold: true, size: 28, before: 120, after: doc.subtitle ? 60 : 220 }));
    if (doc.subtitle) {
      body.push(docxPara(doc.subtitle, { align: "center", size: 26, color: "333333", after: 220 }));
    }
    for (const sec of doc.sections) {
      if (sec.heading) {
        const isCenterHeading = /^(ПРОШУ|ТРЕБУЮ|ЗАЯВЛЯЮ):?$/i.test(sec.heading);
        body.push(docxPara(sec.heading, { align: isCenterHeading ? "center" : "left", bold: true, size: 28, before: 180, after: 100 }));
      }
      for (const p of sec.paragraphs) {
        body.push(docxPara(p, { align: "both", firstLine: 709, after: 120, size: 28 }));
      }
      for (const b of sec.bullets) {
        const lineTxt = /^\d+[.)]\s+/.test(b) ? b : ("•  " + b);
        body.push(docxPara(lineTxt, { align: "both", indentLeft: 709, after: 80, size: 28 }));
      }
    }
    if (doc.attachments && doc.attachments.length) {
      body.push(docxPara("Приложения:", { align: "left", bold: true, size: 26, before: 180, after: 80 }));
      for (const att of doc.attachments) {
        const lineTxt = /^\d+[.)]\s+/.test(att) ? att : ("•  " + att);
        body.push(docxPara(lineTxt, { align: "left", indentLeft: 420, after: 60, size: 26 }));
      }
    }
    if (doc.signature) {
      body.push(docxPara("", { after: 240 }));
      const left = [doc.signature.date || doc.date, doc.signature.role].filter(Boolean).join("   ");
      const right = doc.signature.name ? "__________________  / " + doc.signature.name + " /" : "__________________";
      body.push(docxPara(left ? (left + "        " + right) : right, { align: "right", after: 80, size: 26 }));
    }

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>
        <w:sz w:val="28"/>
        <w:szCs w:val="28"/>
        <w:lang w:val="ru-RU"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
</w:styles>`;

    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    return buildZip([
      { name: "[Content_Types].xml", data: contentTypes },
      { name: "_rels/.rels", data: rels },
      { name: "word/document.xml", data: documentXml },
      { name: "word/styles.xml", data: stylesXml },
      { name: "word/_rels/document.xml.rels", data: docRels }
    ]);
  }

  /* ---------- .PDF (Multi-page A4 via Canvas JPEG -> PDF 1.4, full Cyrillic support) ---------- */
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || "").split(/\s+/);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? (cur + " " + w) : w;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  }

  function renderDocPagesToJpeg(doc) {
    if (typeof document === "undefined" || !document.createElement) return [];
    const W = 1240;
    const H = 1754;
    const mLeft = 150;
    const mRight = 95;
    const mTop = 120;
    const mBottom = 120;
    const maxW = W - mLeft - mRight;

    const pages = [];
    let canvas, ctx, y;
    const newPage = () => {
      canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#111111";
      y = mTop;
      pages.push(canvas);
    };
    const ensureSpace = (need) => {
      if (y + need > H - mBottom) newPage();
    };

    newPage();

    if (doc.header_right.length) {
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#222222";
      const hMax = Math.round(maxW * 0.55);
      for (const h of doc.header_right) {
        const lines = wrapCanvasText(ctx, h, hMax);
        for (const ln of lines) {
          ensureSpace(36);
          const tw = ctx.measureText(ln).width;
          ctx.fillText(ln, W - mRight - tw, y);
          y += 34;
        }
      }
      y += 36;
    }

    if (doc.city || doc.date) {
      ctx.font = "24px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#444444";
      ensureSpace(38);
      ctx.fillText([doc.city, doc.date].filter(Boolean).join("    "), mLeft, y);
      y += 42;
    }

    ctx.font = "bold 36px Georgia, 'Times New Roman', serif";
    ctx.fillStyle = "#000000";
    for (const ln of wrapCanvasText(ctx, doc.title, maxW)) {
      ensureSpace(50);
      const tw = ctx.measureText(ln).width;
      ctx.fillText(ln, mLeft + Math.max(0, (maxW - tw) / 2), y);
      y += 48;
    }
    if (doc.subtitle) {
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#555555";
      for (const ln of wrapCanvasText(ctx, doc.subtitle, maxW)) {
        ensureSpace(38);
        const tw = ctx.measureText(ln).width;
        ctx.fillText(ln, mLeft + Math.max(0, (maxW - tw) / 2), y);
        y += 36;
      }
    }
    y += 28;

    for (const sec of doc.sections) {
      if (sec.heading) {
        ctx.font = "bold 28px Georgia, 'Times New Roman', serif";
        ctx.fillStyle = "#111111";
        y += 14;
        for (const ln of wrapCanvasText(ctx, sec.heading, maxW)) {
          ensureSpace(40);
          ctx.fillText(ln, mLeft, y);
          y += 38;
        }
        y += 6;
      }
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#111111";
      for (const p of sec.paragraphs) {
        const lines = wrapCanvasText(ctx, "    " + p, maxW);
        for (const ln of lines) {
          ensureSpace(38);
          ctx.fillText(ln, mLeft, y);
          y += 36;
        }
        y += 14;
      }
      for (const b of sec.bullets) {
        const prefix = /^\d+[.)]\s+/.test(b) ? "" : "•  ";
        const lines = wrapCanvasText(ctx, prefix + b, maxW - 40);
        for (const ln of lines) {
          ensureSpace(38);
          ctx.fillText(ln, mLeft + 40, y);
          y += 36;
        }
        y += 8;
      }
    }

    if (doc.attachments && doc.attachments.length) {
      y += 18;
      ensureSpace(44);
      ctx.font = "bold 26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#111111";
      ctx.fillText("Приложения:", mLeft, y);
      y += 36;
      ctx.font = "24px Georgia, 'Times New Roman', serif";
      for (const att of doc.attachments) {
        const prefix = /^\d+[.)]\s+/.test(att) ? "" : "•  ";
        const lines = wrapCanvasText(ctx, prefix + att, maxW - 30);
        for (const ln of lines) {
          ensureSpace(34);
          ctx.fillText(ln, mLeft + 30, y);
          y += 32;
        }
        y += 6;
      }
    }

    if (doc.signature) {
      y += 40;
      ensureSpace(60);
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#111111";
      const left = [doc.signature.date || doc.date, doc.signature.role].filter(Boolean).join(" • ");
      const right = doc.signature.name ? "________________  / " + doc.signature.name + " /" : "________________";
      if (left) ctx.fillText(left, mLeft, y);
      const rw = ctx.measureText(right).width;
      ctx.fillText(right, W - mRight - rw, y);
    }

    // Номера страниц, если больше 1 страницы
    if (pages.length > 1) {
      pages.forEach((cv, idx) => {
        const c2 = cv.getContext("2d");
        c2.font = "20px Georgia, serif";
        c2.fillStyle = "#777777";
        const label = (idx + 1) + " / " + pages.length;
        const tw = c2.measureText(label).width;
        c2.fillText(label, (W - tw) / 2, H - 55);
      });
    }

    return pages.map(cv => {
      const dataUrl = cv.toDataURL("image/jpeg", 0.9);
      const b64 = dataUrl.split(",")[1] || "";
      return { bytes: b64ToBytes(b64), width: W, height: H };
    });
  }

  function packJpegsIntoPdf(jpegPages) {
    const chunks = [];
    const offsets = [0];
    let len = 0;
    const pushStr = (s) => { const b = utf8(s); chunks.push(b); len += b.length; };
    const pushBytes = (b) => { chunks.push(b); len += b.length; };

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
    const n = jpegPages.length;
    // Object numbering: 1=Catalog, 2=Pages, per page i (0..n-1): img=3+i*3, content=4+i*3, page=5+i*3
    const pageIds = [];
    for (let i = 0; i < n; i++) pageIds.push(5 + i * 3);

    const startObj = (id) => { offsets[id] = len; pushStr(id + " 0 obj\n"); };

    startObj(1);
    pushStr("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    startObj(2);
    pushStr("<< /Type /Pages /Kids [" + pageIds.map(id => id + " 0 R").join(" ") + "] /Count " + n + " >>\nendobj\n");

    for (let i = 0; i < n; i++) {
      const pg = jpegPages[i];
      const imgId = 3 + i * 3;
      const cntId = 4 + i * 3;
      const pgId = 5 + i * 3;

      startObj(imgId);
      pushStr(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`);
      pushBytes(pg.bytes);
      pushStr("\nendstream\nendobj\n");

      const content = `q\n595.28 0 0 841.89 0 0 cm\n/Im${i} Do\nQ\n`;
      startObj(cntId);
      pushStr(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);

      startObj(pgId);
      pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`);
    }

    const xrefPos = len;
    const totalObjs = 2 + n * 3;
    pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= totalObjs; id++) {
      pushStr(String(offsets[id] || 0).padStart(10, "0") + " 00000 n \n");
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

    const out = new Uint8Array(len);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.length; }
    return out;
  }

  function buildFallbackTextPdf(doc) {
    // Minimal PDF fallback for non-DOM environments
    const plain = (doc.title || "Document").replace(/[^\x20-\x7E]/g, "?");
    const stream = `BT /F1 14 Tf 50 760 Td (${plain.replace(/[()\\]/g, "")}) Tj ET`;
    const objs = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
      `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`
    ];
    let pdf = "%PDF-1.4\n";
    const offs = [0];
    for (const o of objs) { offs.push(pdf.length); pdf += o; }
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++) pdf += String(offs[i]).padStart(10, "0") + " 00000 n \n";
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return utf8(pdf);
  }

  function buildPdfBytes(docObj) {
    const doc = normDocObject(docObj, "");
    const jpegs = renderDocPagesToJpeg(doc);
    if (jpegs.length) return packJpegsIntoPdf(jpegs);
    return buildFallbackTextPdf(doc);
  }

  /* ---------- .PAGES (Apple Pages '09 ZIP package with index.xml + QuickLook/Preview.pdf) ---------- */
  function buildPagesBytes(docObj) {
    const doc = normDocObject(docObj, "");
    const paras = [];
    for (const h of doc.header_right) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Right">${xmlEsc(h)}<sf:br/></sf:p>`);
    if (doc.city || doc.date) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc([doc.city, doc.date].filter(Boolean).join(" — "))}<sf:br/></sf:p>`);
    paras.push(`<sf:p sf:style="SFWPParagraphStyle-Title">${xmlEsc(doc.title)}<sf:br/></sf:p>`);
    if (doc.subtitle) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc(doc.subtitle)}<sf:br/></sf:p>`);
    for (const sec of doc.sections) {
      if (sec.heading) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Heading">${xmlEsc(sec.heading)}<sf:br/></sf:p>`);
      for (const p of sec.paragraphs) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc(p)}<sf:br/></sf:p>`);
      for (const b of sec.bullets) {
        const prefix = /^\d+[.)]\s+/.test(b) ? "" : "• ";
        paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc(prefix + b)}<sf:br/></sf:p>`);
      }
    }
    if (doc.attachments && doc.attachments.length) {
      paras.push(`<sf:p sf:style="SFWPParagraphStyle-Heading">Приложения:<sf:br/></sf:p>`);
      for (const att of doc.attachments) {
        const prefix = /^\d+[.)]\s+/.test(att) ? "" : "• ";
        paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc(prefix + att)}<sf:br/></sf:p>`);
      }
    }
    if (doc.signature) {
      const sig = [doc.signature.role, doc.signature.name, doc.signature.date].filter(Boolean).join(" / ");
      paras.push(`<sf:p sf:style="SFWPParagraphStyle-Right">${xmlEsc(sig)}<sf:br/></sf:p>`);
    }

    const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sl:document xmlns:sfa="http://developer.apple.com/namespaces/sfa" xmlns:sf="http://developer.apple.com/namespaces/sf" xmlns:sl="http://developer.apple.com/namespaces/sl" sl:version="92008102400">
  <sl:slprint-info sfa:ID="SLPrintInfo-0" sl:page-width="595" sl:page-height="842"/>
  <sf:text-storage sf:kind="body" sfa:ID="SFWPStorage-0">
    <sf:text-body>
      <sf:section sf:name="Chapter 1">
        <sf:layout>
          ${paras.join("\n          ")}
        </sf:layout>
      </sf:section>
    </sf:text-body>
  </sf:text-storage>
</sl:document>`;

    const previewPdf = buildPdfBytes(doc);
    return buildZip([
      { name: "index.xml", data: indexXml },
      { name: "QuickLook/Preview.pdf", data: previewPdf }
    ]);
  }

  function generateDocFile(docObj, forcedFormat) {
    const doc = normDocObject(docObj, "", forcedFormat);
    const fmt = DOC_FORMATS[doc.format] ? doc.format : "docx";
    const meta = DOC_FORMATS[fmt];
    let bytes;
    if (fmt === "pdf") bytes = buildPdfBytes(doc);
    else if (fmt === "txt") bytes = buildTxtBytes(doc);
    else if (fmt === "pages") bytes = buildPagesBytes(doc);
    else bytes = buildDocxBytes(doc);

    const name = sanitizeFilename(doc.filename, "document") + "." + meta.ext;
    const blob = typeof Blob !== "undefined" ? new Blob([bytes], { type: meta.mime }) : null;
    const readableText = buildReadableText(doc);
    return { bytes, blob, mime: meta.mime, name, format: fmt, doc, readableText };
  }

  function docToEditFields(docObj) {
    const doc = normDocObject(docObj, "", "docx");
    const bodyParts = [];
    for (const sec of doc.sections) {
      if (sec.heading) bodyParts.push(sec.heading);
      for (const p of sec.paragraphs) bodyParts.push(p);
      if (sec.bullets && sec.bullets.length) {
        bodyParts.push(sec.bullets.map(b => (/^\d+[.)]\s+/.test(b) ? b : ("• " + b))).join("\n"));
      }
    }
    if (doc.attachments && doc.attachments.length) {
      bodyParts.push("Приложения:\n" + doc.attachments.map(a => (/^\d+[.)]\s+/.test(a) ? a : ("• " + a))).join("\n"));
    }
    return {
      title: doc.title || "",
      subtitle: doc.subtitle || "",
      headerRight: (doc.header_right || []).join("\n"),
      cityDate: [doc.city, doc.date].filter(Boolean).join(" — "),
      bodyText: bodyParts.join("\n\n"),
      sigRole: (doc.signature && doc.signature.role) || "",
      sigName: (doc.signature && doc.signature.name) || "",
      sigDate: (doc.signature && doc.signature.date) || ""
    };
  }

  function applyEditsToDoc(origObj, fields) {
    const base = normDocObject(origObj, "", "docx");
    const f = fields && typeof fields === "object" ? fields : {};
    const title = cleanDocLine(f.title || base.title || "ДОКУМЕНТ") || "ДОКУМЕНТ";
    const subtitle = cleanDocLine(f.subtitle || "");
    const headerRight = String(f.headerRight || "")
      .split(/\r?\n/)
      .map(l => cleanDocLine(l))
      .filter(Boolean);

    let city = "";
    let date = "";
    const cd = cleanDocLine(f.cityDate || "");
    if (cd) {
      const m = cd.split(/\s*[—–]\s*/);
      if (m.length >= 2) {
        city = m[0].trim();
        date = m.slice(1).join(" — ").trim();
      } else if (/^г\./i.test(cd)) {
        city = cd;
      } else {
        date = cd;
      }
    }

    const rawBlocks = String(f.bodyText || "").replace(/\r\n/g, "\n").split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
    const sections = [];
    const attachments = [];
    let curSec = { heading: "", paragraphs: [], bullets: [] };
    const flushSec = () => {
      if (curSec.heading || curSec.paragraphs.length || curSec.bullets.length) {
        sections.push(curSec);
        curSec = { heading: "", paragraphs: [], bullets: [] };
      }
    };

    for (const blk of rawBlocks) {
      const lines = blk.split("\n").map(l => l.trim()).filter(Boolean);
      if (!lines.length) continue;

      if (/^приложения:?$/i.test(lines[0])) {
        for (let i = 1; i < lines.length; i++) {
          const item = cleanDocLine(lines[i].replace(/^[•\-*]\s+/, ""));
          if (item) attachments.push(item);
        }
        continue;
      }

      if (lines.length === 1) {
        const line = cleanDocLine(lines[0]);
        const isBullet = /^[•\-*]\s+/.test(lines[0]);
        const isShortHeading = !isBullet && line.length <= 64 && (/:$/.test(line) || (line === line.toUpperCase() && /[А-ЯA-Z]/.test(line)));
        if (isShortHeading) {
          flushSec();
          curSec.heading = line;
        } else if (isBullet) {
          curSec.bullets.push(cleanDocLine(lines[0].replace(/^[•\-*]\s+/, "")));
        } else {
          curSec.paragraphs.push(line);
        }
        continue;
      }

      const allList = lines.every(l => /^([•\-*]|\d+[.)])\s+/.test(l));
      if (allList) {
        for (const l of lines) {
          curSec.bullets.push(cleanDocLine(l.replace(/^[•\-*]\s+/, "")));
        }
        continue;
      }

      // Если первая строка — короткий заголовок, а дальше абзацы/пункты
      const firstClean = cleanDocLine(lines[0]);
      if (firstClean.length <= 64 && (/:$/.test(firstClean) || (firstClean === firstClean.toUpperCase() && /[А-ЯA-Z]/.test(firstClean)))) {
        flushSec();
        curSec.heading = firstClean;
        for (let i = 1; i < lines.length; i++) {
          if (/^([•\-*]|\d+[.)])\s+/.test(lines[i])) curSec.bullets.push(cleanDocLine(lines[i].replace(/^[•\-*]\s+/, "")));
          else curSec.paragraphs.push(cleanDocLine(lines[i]));
        }
      } else {
        curSec.paragraphs.push(cleanDocLine(lines.join(" ")));
      }
    }
    flushSec();

    const sigRole = cleanDocLine(f.sigRole || "");
    const sigName = cleanDocLine(f.sigName || "");
    const sigDate = cleanDocLine(f.sigDate || "");
    const signature = (sigRole || sigName || sigDate) ? { role: sigRole, name: sigName, date: sigDate } : null;

    return normDocObject({
      filename: base.filename || sanitizeFilename(title, "document"),
      format: "docx",
      title,
      subtitle,
      header_right: headerRight,
      city,
      date,
      sections: sections.length ? sections : [{ heading: "", paragraphs: [""], bullets: [] }],
      attachments,
      signature,
      summary: base.summary || ""
    }, "", "docx");
  }

  root.DocGen = {
    DOC_FORMATS,
    detectDocFormat,
    buildDocSystemPrompt,
    parseDocJson,
    buildReadableText,
    docToEditFields,
    applyEditsToDoc,
    buildTxtBytes,
    buildDocxBytes,
    buildPdfBytes,
    buildPagesBytes,
    generateDocFile
  };
})(typeof window !== "undefined" ? window : globalThis);

