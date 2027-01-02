import { authUser } from "../core/auth.js";
import { logErr, readJson, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import { loadManaged } from "../services/managed.js";
import {
  addMemory,
  clearMemories,
  dedupeMemories,
  deleteMemory,
  extractFactsLocal,
  extractFactsWithCloud,
  formatFactsPrompt,
  getChatSummary,
  getMemorySettings,
  listMemories,
  mergeProjectSummaryLocal,
  needsCrossChatContext,
  normCategory,
  normFactText,
  replaceMemories,
  saveChatSummary,
  saveMemorySettings,
  searchPastChats,
  searchProjectChatsD1,
  selectRelevantFacts,
  summarizeLocal,
  summarizeProjectDeltaWithCloud,
  summarizeWithCloud,
  updateMemory,
  upsertMemories
} from "../services/memory.js";

/* =====================================================================
   API СИСТЕМЫ КОНТЕКСТА И ПАМЯТИ (D1, привязка к Telegram ID)
   ===================================================================== */
export async function handleMemory(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);
    const p = url.pathname, m = request.method;
    const uid = a.userId;
    const isAdmin = !!a.isAdmin;

    // GET /memory — список всех фактов и настроек памяти пользователя (без дублей)
    if (p === "/memory" && m === "GET") {
      const [settings, rawFacts] = await Promise.all([
        getMemorySettings(env, uid),
        listMemories(env, uid)
      ]);
      const facts = dedupeMemories(rawFacts);
      return response({ ok: true, settings, facts, count: facts.length });
    }

    // PUT /memory/bulk — сохранение отредактированного текста памяти (1 строка = 1 факт)
    if (p === "/memory/bulk" && m === "PUT") {
      if (await rateLimited(env, "mem:" + uid)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
      const body = await readJson(request) || {};
      const lines = Array.isArray(body.items)
        ? body.items
        : String(body.text || "").split(/\r?\n/);
      const facts = await replaceMemories(env, uid, lines);
      return response({ ok: true, facts, count: facts.length });
    }

    // POST /memory — ручное добавление факта
    if (p === "/memory" && m === "POST") {
      if (await rateLimited(env, "mem:" + uid)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
      const body = await readJson(request);
      if (!body || !normFactText(body.content)) {
        return response({ error: "Текст факта не может быть пустым" }, 400);
      }
      const saved = await addMemory(env, uid, {
        category: normCategory(body.category),
        content: body.content,
        source_chat_id: String(body.chat_id || "")
      });
      return response({ ok: true, fact: saved });
    }

    // DELETE /memory — полная очистка памяти (опционально ?summaries=1)
    if (p === "/memory" && m === "DELETE") {
      const includeSummaries = url.searchParams.get("summaries") === "1";
      await clearMemories(env, uid, includeSummaries);
      return response({ ok: true, cleared: true, summaries_cleared: includeSummaries });
    }

    // PUT /memory/settings — переключатели автозапоминания и кросс-чатового контекста
    if (p === "/memory/settings" && m === "PUT") {
      const body = await readJson(request);
      if (!body || typeof body !== "object") return response({ error: "Некорректный формат запроса" }, 400);
      const settings = await saveMemorySettings(env, uid, {
        auto_remember: typeof body.auto_remember === "boolean" ? body.auto_remember : undefined,
        cross_chat: typeof body.cross_chat === "boolean" ? body.cross_chat : undefined
      });
      return response({ ok: true, settings });
    }

    // POST /memory/context — компактная сборка контекста перед запросом к модели
    if (p === "/memory/context" && m === "POST") {
      const body = await readJson(request) || {};
      const query = String(body.query || "").slice(0, 2000);
      const chatId = String(body.chat_id || "").slice(0, 80);
      const projectId = String(body.project_id || "").trim().slice(0, 80);
      const projectSearchNeeded = !!body.project_search_needed;
      const forceCross = !!body.force_cross_chat;

      const [settings, allFacts, sumObj] = await Promise.all([
        getMemorySettings(env, uid),
        listMemories(env, uid),
        chatId ? getChatSummary(env, uid, chatId) : Promise.resolve(null)
      ]);

      const selected = selectRelevantFacts(allFacts, query);
      const factsPrompt = formatFactsPrompt(selected);

      let pastContext = "";
      let pastChats = [];
      let projectHistoryContext = "";
      let projectHistoryChats = [];

      if (projectId) {
        // Внутри проекта ищем по индексу D1 этого проекта (0 AI-вызовов), не сканируя чужие чаты
        if (projectSearchNeeded) {
          const coveredArr = Array.isArray(body.project_covered_terms)
            ? body.project_covered_terms.slice(0, 80).map(x => String(x || "").trim().toLowerCase()).filter(Boolean)
            : [];
          const foundProj = await searchProjectChatsD1(env, uid, projectId, query, chatId, {
            maxChars: 1400,
            limit: 4,
            coveredTokens: coveredArr.length ? new Set(coveredArr) : null
          });
          projectHistoryContext = foundProj.text;
          projectHistoryChats = foundProj.chats;
        }
        if (settings.cross_chat && forceCross) {
          const found = await searchPastChats(env, uid, query, chatId, 2);
          pastContext = found.text;
          pastChats = found.chats;
        }
      } else if (settings.cross_chat && (forceCross || needsCrossChatContext(query))) {
        const found = await searchPastChats(env, uid, query, chatId, 3);
        pastContext = found.text;
        pastChats = found.chats;
      }

      return response({
        ok: true,
        auto_remember: settings.auto_remember,
        cross_chat: settings.cross_chat,
        facts: selected,
        facts_count: allFacts.length,
        facts_prompt: factsPrompt,
        summary: sumObj ? sumObj.summary : "",
        summary_covered: sumObj ? sumObj.covered_count : 0,
        past_context: pastContext,
        past_chats: pastChats,
        project_history_context: projectHistoryContext,
        project_history_chats: projectHistoryChats
      });
    }

    // POST /memory/extract — автоматическое извлечение и сохранение устойчивых фактов (после ответа)
    if (p === "/memory/extract" && m === "POST") {
      if (await rateLimited(env, "memext:" + uid)) return response({ ok: true, saved: [], skipped: true, reason: "rate" });
      const body = await readJson(request) || {};
      const settings = await getMemorySettings(env, uid);
      if (!settings.auto_remember) {
        return response({ ok: true, saved: [], skipped: true, reason: "disabled" });
      }
      const userText = String(body.user_text || "").trim().slice(0, 2000);
      const assistantText = String(body.assistant_text || "").trim().slice(0, 800);
      const chatId = String(body.chat_id || "").slice(0, 80);
      if (!userText || userText.length < 8) return response({ ok: true, saved: [] });

      // 1. Облачное извлечение СТРОГО для системных ключей (админ / подписка) — BYOK баланс админа не трогает.
      // Если облачная модель вернула факты, НЕ смешиваем их с локальными regex (иначе получаются 2 дубля одной мысли).
      let candidates = [];
      if (!body.is_byok && userText.length >= 12) {
        const managed = isAdmin ? null : await loadManaged(env, uid);
        if (isAdmin || managed) {
          const cloudFacts = await extractFactsWithCloud(env, uid, managed, isAdmin, userText, assistantText);
          if (cloudFacts.length) candidates = cloudFacts;
        }
      }

      // 2. Локальное извлечение (0 токенов) — fallback для BYOK или если облако не вернуло фактов
      if (!candidates.length) {
        candidates = extractFactsLocal(userText);
      }

      // 3. Опциональные факты от клиентского BYOK-ключа (если клиент сам извлёк)
      if (Array.isArray(body.client_facts) && body.client_facts.length) {
        candidates = candidates.concat(
          body.client_facts.slice(0, 4).map(x => ({
            category: normCategory(x && x.category),
            content: normFactText(x && x.content)
          })).filter(x => x.content)
        );
      }

      if (!candidates.length) return response({ ok: true, saved: [] });
      const saved = await upsertMemories(env, uid, candidates, chatId);
      return response({ ok: true, saved });
    }

    // POST /memory/summarize — сжатие старых сообщений диалога или delta-обновление резюме проекта
    if (p === "/memory/summarize" && m === "POST") {
      if (await rateLimited(env, "memsum:" + uid)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
      const body = await readJson(request) || {};
      const chatId = String(body.chat_id || "").trim().slice(0, 80);
      if (!/^[\w-]{4,80}$/.test(chatId)) return response({ error: "Некорректный chat_id" }, 400);
      const isProjectScope = body.scope === "project";
      const prevSummary = String(body.prev_summary || "").slice(0, isProjectScope ? 2600 : 1200);
      const coveredCount = Math.max(0, Math.round(Number(body.covered_count) || 0));
      const messages = Array.isArray(body.messages) ? body.messages.slice(0, isProjectScope ? 24 : 40) : [];
      if (!messages.length) return response({ error: "Нет сообщений для сжатия" }, 400);
      const excludeModel = typeof body.exclude_model === "string" ? body.exclude_model.trim().slice(0, 140) : "";
      const preferredModels = Array.isArray(body.preferred_models)
        ? body.preferred_models.slice(0, 6).map(x => String(x || "").trim().slice(0, 140)).filter(Boolean)
        : [];

      if (isProjectScope) {
        const projectId = String(body.project_id || chatId.replace(/^proj_/, "")).trim().slice(0, 80);
        const projectName = String(body.project_name || "Проект").trim().slice(0, 80);
        let pRes;
        if (body.is_byok) {
          const merged = mergeProjectSummaryLocal(prevSummary, messages, 2200);
          pRes = { summary: merged, unchanged: merged === prevSummary, model: "local", provider: "local", engine: "local", usage: { prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 } };
        } else {
          const managed = isAdmin ? null : await loadManaged(env, uid);
          if (isAdmin || managed) {
            pRes = await summarizeProjectDeltaWithCloud(env, uid, managed, isAdmin, {
              projectId,
              projectName,
              prevSummary,
              deltaMessages: messages,
              excludeModel,
              preferredModels
            });
          } else {
            const merged = mergeProjectSummaryLocal(prevSummary, messages, 2200);
            pRes = { summary: merged, unchanged: merged === prevSummary, model: "local", provider: "local", engine: "local", usage: { prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 } };
          }
        }
        const sumOut = String((pRes && pRes.summary) || "").trim();
        if (sumOut) {
          await saveChatSummary(env, uid, chatId, { summary: sumOut.slice(0, 1200), covered_count: coveredCount });
        }
        return response({
          ok: true,
          summary: sumOut,
          unchanged: !!(pRes && pRes.unchanged),
          covered_count: coveredCount,
          model: (pRes && pRes.model) || "local",
          provider: (pRes && pRes.provider) || "local",
          engine: (pRes && pRes.engine) || "local",
          usage: (pRes && pRes.usage) || { prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 }
        });
      }

      let summary = "";
      let usedModel = "local";
      let usedEngine = "local";
      if (body.is_byok) {
        // Для BYOK никогда не тратим системные ключи
        summary = summarizeLocal(messages, prevSummary);
      } else {
        const managed = isAdmin ? null : await loadManaged(env, uid);
        if (isAdmin || managed) {
          const sumRes = await summarizeWithCloud(env, uid, managed, isAdmin, messages, prevSummary, {
            excludeModel,
            preferredModels
          });
          if (sumRes && typeof sumRes === "object") {
            summary = sumRes.summary || "";
            usedModel = sumRes.model || "local";
            usedEngine = sumRes.engine || "local";
          } else {
            summary = String(sumRes || "");
          }
        } else {
          summary = summarizeLocal(messages, prevSummary);
        }
      }
      if (!summary) return response({ ok: true, summary: "", covered_count: coveredCount, model: usedModel, engine: usedEngine });
      const saved = await saveChatSummary(env, uid, chatId, { summary, covered_count: coveredCount });
      return response({ ok: true, summary: saved.summary, covered_count: saved.covered_count, updated_at: saved.updated_at, model: usedModel, engine: usedEngine });
    }

    // PUT /memory/summary/:chatId — сохранить готовое резюме чата
    const msum = p.match(/^\/memory\/summary\/([\w-]{4,80})$/);
    if (msum && m === "PUT") {
      const body = await readJson(request) || {};
      const saved = await saveChatSummary(env, uid, msum[1], {
        summary: String(body.summary || ""),
        covered_count: Number(body.covered_count) || 0
      });
      if (!saved) return response({ error: "Пустое резюме" }, 400);
      return response({ ok: true, ...saved });
    }

    // PUT /memory/:id и DELETE /memory/:id — редактирование и удаление одного факта
    const mid = p.match(/^\/memory\/([\w-]{4,80})$/);
    if (mid && m === "PUT") {
      const body = await readJson(request) || {};
      if (!normFactText(body.content)) return response({ error: "Текст факта не может быть пустым" }, 400);
      const updated = await updateMemory(env, uid, mid[1], {
        category: normCategory(body.category),
        content: body.content
      });
      if (!updated) return response({ error: "Запись не найдена" }, 404);
      return response({ ok: true, fact: updated });
    }
    if (mid && m === "DELETE") {
      const ok = await deleteMemory(env, uid, mid[1]);
      if (!ok) return response({ error: "Запись не найдена" }, 404);
      return response({ ok: true, deleted: mid[1] });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("memory", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
