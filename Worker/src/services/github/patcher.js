import {
  GITHUB_REPO,
  PATCH_ALLOWED_PATH_RE,
  PATCH_MAX_FILES,
  PATCH_MAX_OPS,
  PATCH_PROTECTED_DELETE,
  THEME_FILE_RE
} from "../../config/constants.js";
import { fetchRepoFileText, ghApi, ghBlobText, ghTreeMap } from "./client.js";
import {
  bumpAssetVersions,
  computeLineStatsAndDiff,
  parsePatchInput,
  validateCssSyntax,
  validateHtmlSyntax,
  validateJsSyntax
} from "./validators.js";

export async function preparePatchPlan(env, rawPatch) {
  const repo = String(env.GITHUB_REPO || GITHUB_REPO).trim();
  const branch = String(env.GITHUB_BRANCH || "").trim();
  if (!branch) {
    return {
      ok: false,
      errors: ["Не задана переменная окружения GITHUB_BRANCH в Cloudflare Worker (укажите целевую ветку, например dev или main)."],
      repo,
      branch: ""
    };
  }
  const errors = [];
  let spec;
  try {
    spec = parsePatchInput(rawPatch);
  } catch (e) {
    return { ok: false, errors: [(e && e.message) || "Некорректный формат патча"], repo, branch };
  }

  const message = String(spec.message || "chore: patch via admin panel").trim().slice(0, 120) || "chore: patch via admin panel";
  const bumpCache = spec.bumpCache !== false;
  const ops = Array.isArray(spec.ops) ? spec.ops : [];
  if (!ops.length) return { ok: false, errors: ["Список операций ops пуст"], repo, branch };
  if (ops.length > PATCH_MAX_OPS) return { ok: false, errors: [`Слишком много операций (максимум ${PATCH_MAX_OPS})`], repo, branch };

  const uniquePaths = new Set();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op || typeof op !== "object") { errors.push(`Операция #${i + 1}: неверный формат`); continue; }
    const fp = String(op.file || "").trim().replace(/^\/+/, "");
    if (!fp || fp.includes("..") || !PATCH_ALLOWED_PATH_RE.test(fp)) {
      errors.push(`Операция #${i + 1}: путь «${fp || "(пусто)"}» не разрешён белым списком`);
      continue;
    }
    const act = String(op.action || "replace").toLowerCase();
    if (!["replace", "append", "prepend", "create", "overwrite", "delete", "move"].includes(act)) {
      errors.push(`Операция #${i + 1} (${fp}): неизвестное действие «${act}»`);
      continue;
    }
    if (act === "delete" && PATCH_PROTECTED_DELETE.has(fp)) {
      errors.push(`Операция #${i + 1}: защищённый файл «${fp}» нельзя удалить патчем`);
      continue;
    }
    if (act === "move") {
      const fromFp = String(op.from || "").trim().replace(/^\/+/, "");
      if (!fromFp || fromFp.includes("..") || !PATCH_ALLOWED_PATH_RE.test(fromFp)) {
        errors.push(`Операция #${i + 1}: исходный путь «${fromFp || "(пусто)"}» не разрешён белым списком`);
        continue;
      }
      if (PATCH_PROTECTED_DELETE.has(fromFp)) {
        errors.push(`Операция #${i + 1}: защищённый файл «${fromFp}» нельзя переносить патчем`);
        continue;
      }
      if (fromFp === fp) {
        errors.push(`Операция #${i + 1}: исходный и целевой пути совпадают (${fp})`);
        continue;
      }
      uniquePaths.add(fromFp);
    }
    uniquePaths.add(fp);
  }
  if (uniquePaths.size > PATCH_MAX_FILES) {
    errors.push(`Затронуто слишком много файлов (${uniquePaths.size}, максимум ${PATCH_MAX_FILES})`);
  }
  if (errors.length) return { ok: false, errors, repo, branch };

  // Загружаем исходные версии всех затронутых файлов
  const filesMap = new Map();
  try {
    await Promise.all(Array.from(uniquePaths).map(async fp => {
      const f = await fetchRepoFileText(env, repo, branch, fp);
      filesMap.set(fp, {
        path: fp,
        existed: f.exists,
        original: f.content,
        current: f.content,
        deleted: false,
        kind: f.exists ? "replace" : "create",
        warnings: [],
        note: ""
      });
    }));
  } catch (e) {
    return { ok: false, errors: [(e && e.message) || "Не удалось загрузить файлы с GitHub"], repo, branch };
  }

  // Применяем операции последовательно в памяти
  const movedThemes = {};
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const fp = String(op.file || "").trim().replace(/^\/+/, "");
    const act = String(op.action || "replace").toLowerCase();
    const st = filesMap.get(fp);
    if (!st) continue;

    if (act === "create") {
      if (st.existed && !st.deleted) {
        errors.push(`#${i + 1} (${fp}): файл уже существует — используйте action:"overwrite" или "replace"`);
        continue;
      }
      if (typeof op.content !== "string") { errors.push(`#${i + 1} (${fp}): требуется строковое поле content`); continue; }
      st.current = op.content;
      st.deleted = false;
      st.kind = "create";
      st.note = "Новый файл";
    } else if (act === "overwrite") {
      if (typeof op.content !== "string") { errors.push(`#${i + 1} (${fp}): требуется строковое поле content`); continue; }
      st.current = op.content;
      st.deleted = false;
      st.kind = st.existed ? "overwrite" : "create";
      st.note = st.existed ? "Полная замена" : "Новый файл";
    } else if (act === "delete") {
      if (!st.existed) { errors.push(`#${i + 1} (${fp}): файл не найден для удаления`); continue; }
      st.deleted = true;
      st.current = "";
      st.kind = "delete";
      st.note = "Удаление файла";
    } else if (act === "move") {
      const fromFp = String(op.from || "").trim().replace(/^\/+/, "");
      const src = filesMap.get(fromFp);
      if (!src || !src.existed || src.deleted) {
        if (op.optional) continue;
        errors.push(`#${i + 1}: исходный файл «${fromFp}» не найден на GitHub`);
        continue;
      }
      st.current = src.current;
      st.deleted = false;
      st.kind = st.existed ? "overwrite" : "create";
      st.note = "Перенесено из " + fromFp;
      src.deleted = true;
      src.current = "";
      src.kind = "delete";
      src.note = "Перенесено в " + fp;
      if (THEME_FILE_RE.test(fromFp) && THEME_FILE_RE.test(fp)) movedThemes[fromFp] = fp;
    } else if (act === "append" || act === "prepend") {
      if (!st.existed || st.deleted) { errors.push(`#${i + 1} (${fp}): файл не существует`); continue; }
      const chunk = typeof op.content === "string" ? op.content : (typeof op.replace === "string" ? op.replace : null);
      if (chunk === null) { errors.push(`#${i + 1} (${fp}): требуется поле content`); continue; }
      if (op.once !== false && chunk.trim() && st.current.includes(chunk.trim())) {
        st.warnings.push("Фрагмент уже присутствует (пропущен)");
        continue;
      }
      st.current = act === "append" ? (st.current.replace(/\s*$/, "\n") + chunk) : (chunk + "\n" + st.current);
      st.kind = "replace";
      st.note = act === "append" ? "Добавление в конец" : "Добавление в начало";
    } else if (act === "replace") {
      if (!st.existed || st.deleted) { errors.push(`#${i + 1} (${fp}): файл не существует`); continue; }
      if (typeof op.find !== "string" || !op.find.length) { errors.push(`#${i + 1} (${fp}): требуется непустое поле find`); continue; }
      if (typeof op.replace !== "string") { errors.push(`#${i + 1} (${fp}): требуется поле replace`); continue; }
      const parts = st.current.split(op.find);
      const count = parts.length - 1;
      if (count === 0) {
        errors.push(`#${i + 1} (${fp}): фрагмент find не найден в актуальной версии файла`);
        continue;
      }
      if (count > 1 && !op.all) {
        errors.push(`#${i + 1} (${fp}): фрагмент find встречается ${count} раза — уточните контекст (или укажите "all": true)`);
        continue;
      }
      st.current = op.all ? parts.join(op.replace) : (parts[0] + op.replace + parts.slice(1).join(op.find));
      st.kind = "replace";
      st.note = count > 1 ? `Замен: ${count}` : "Точечная замена";
    }
  }

  if (errors.length) return { ok: false, errors, repo, branch };

  // Автоматический сброс кэша ?v= в index.html при изменении css/*.css или js/*.js
  const assetsTouched = Array.from(filesMap.values())
    .filter(st => !st.deleted && st.current !== st.original && /^(?:css|js)\/[^/]+\.(?:css|js)$/i.test(st.path))
    .map(st => st.path);

  if (bumpCache && assetsTouched.length) {
    let idxSt = filesMap.get("index.html");
    if (!idxSt) {
      try {
        const f = await fetchRepoFileText(env, repo, branch, "index.html");
        if (f.exists) {
          idxSt = { path: "index.html", existed: true, original: f.content, current: f.content, deleted: false, kind: "cache", warnings: [], note: "" };
          filesMap.set("index.html", idxSt);
        }
      } catch {}
    }
    if (idxSt && !idxSt.deleted) {
      const nums = Array.from(idxSt.current.matchAll(/\?v=(\d+)/g), m => parseInt(m[1], 10)).filter(Number.isFinite);
      const nextV = (nums.length ? Math.max(...nums) : 41) + 1;
      let bumped = 0;
      for (const ap of assetsTouched) {
        const escAp = ap.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`((?:href|src)=["']${escAp})(?:\\?v=\\d+)?(["'])`, "g");
        const before = idxSt.current;
        idxSt.current = idxSt.current.replace(re, `$1?v=${nextV}$2`);
        if (idxSt.current !== before) bumped++;
      }
      if (bumped > 0) {
        idxSt.note = idxSt.note ? (idxSt.note + ` · авто-кэш ?v=${nextV}`) : `Автосброс кэша ?v=${nextV}`;
      }
    }
  }

  // Собираем только реально изменившиеся файлы и проверяем синтаксис
  const changed = [];
  let themesTouched = false;
  for (const st of filesMap.values()) {
    const isChanged = st.deleted ? st.existed : (!st.existed || st.current !== st.original);
    if (!isChanged) continue;
    if (THEME_FILE_RE.test(st.path)) themesTouched = true;
    if (!st.deleted) {
      if (/\.js$/i.test(st.path)) errors.push(...validateJsSyntax(st.path, st.current));
      else if (/\.css$/i.test(st.path)) errors.push(...validateCssSyntax(st.path, st.current));
      else if (/\.html$/i.test(st.path)) errors.push(...validateHtmlSyntax(st.path, st.current));
    }
    const stat = computeLineStatsAndDiff(st.existed ? st.original : "", st.deleted ? "" : st.current);
    changed.push({
      path: st.path,
      action: st.kind,
      deleted: st.deleted,
      content: st.current,
      added: stat.added,
      removed: stat.removed,
      diff: stat.diff,
      warnings: st.warnings,
      note: st.note
    });
  }

  if (errors.length) return { ok: false, errors, repo, branch };
  if (!changed.length) return { ok: false, errors: ["Изменений не обнаружено: файлы уже совпадают с результатом патча"], repo, branch };

  return { ok: true, repo, branch, message, files: changed, themesTouched, movedThemes };
}

export async function commitAtomicPatch(env, plan) {
  const { repo, branch, message, files } = plan;
  const refRes = await ghApi(env, "GET", `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (!refRes.ok || !refRes.data || !refRes.data.object) {
    throw new Error(`Не удалось получить ветку ${branch} (HTTP ${refRes.status})`);
  }
  const headSha = refRes.data.object.sha;

  const commitRes = await ghApi(env, "GET", `/repos/${repo}/git/commits/${headSha}`);
  if (!commitRes.ok || !commitRes.data || !commitRes.data.tree) {
    throw new Error(`Не удалось прочитать последний коммит (HTTP ${commitRes.status})`);
  }
  const baseTreeSha = commitRes.data.tree.sha;

  const treeEntries = [];
  for (const f of files) {
    if (f.deleted) {
      treeEntries.push({ path: f.path, mode: "100644", type: "blob", sha: null });
    } else {
      const blobRes = await ghApi(env, "POST", `/repos/${repo}/git/blobs`, {
        content: f.content,
        encoding: "utf-8"
      });
      if (!blobRes.ok || !blobRes.data || !blobRes.data.sha) {
        throw new Error(`Не удалось загрузить файл ${f.path} (HTTP ${blobRes.status})`);
      }
      treeEntries.push({ path: f.path, mode: "100644", type: "blob", sha: blobRes.data.sha });
    }
  }

  const treeRes = await ghApi(env, "POST", `/repos/${repo}/git/trees`, {
    base_tree: baseTreeSha,
    tree: treeEntries
  });
  if (!treeRes.ok || !treeRes.data || !treeRes.data.sha) {
    throw new Error(`Не удалось собрать дерево коммита (HTTP ${treeRes.status})`);
  }

  const newCommitRes = await ghApi(env, "POST", `/repos/${repo}/git/commits`, {
    message,
    tree: treeRes.data.sha,
    parents: [headSha]
  });
  if (!newCommitRes.ok || !newCommitRes.data || !newCommitRes.data.sha) {
    throw new Error(`Не удалось создать коммит (HTTP ${newCommitRes.status})`);
  }
  const newCommitSha = newCommitRes.data.sha;

  const updRefRes = await ghApi(env, "PATCH", `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
    sha: newCommitSha,
    force: false
  });
  if (!updRefRes.ok) {
    throw new Error(`Не удалось обновить ветку ${branch} (HTTP ${updRefRes.status}) — возможно, ветка успела измениться`);
  }

  return { commit_sha: newCommitSha, parent_sha: headSha };
}

/* Откат патча: возвращает ТОЛЬКО файлы этого патча к версии до него. Всё, что менялось после (в том числе руками), не трогается.
   Если файл патча уже менялся позже — откат отклоняется, чтобы не затереть чужие правки. */
export async function revertPatch(env, repo, branch, row) {
  let paths = [];
  try { const arr = JSON.parse(row.files || "[]"); if (Array.isArray(arr)) paths = arr.filter(x => typeof x === "string" && PATCH_ALLOWED_PATH_RE.test(x) && !x.includes("..")); } catch {}
  if (!paths.length || !row.commit_sha) return { status: 400, body: { error: "В записи патча нет файлов для отката" } };

  const refRes = await ghApi(env, "GET", `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (!refRes.ok || !refRes.data || !refRes.data.object) throw new Error("Не удалось прочитать ветку " + branch);
  const headSha = refRes.data.object.sha;

  const [head, patched, parent] = await Promise.all([
    ghTreeMap(env, repo, headSha), ghTreeMap(env, repo, row.commit_sha), ghTreeMap(env, repo, row.parent_sha)
  ]);

  const entries = [], conflicts = [], assets = [];
  let touchIndex = false;
  for (const fp of paths) {
    if (fp === "index.html") { touchIndex = true; continue; }
    const h = head.map.get(fp), pt = patched.map.get(fp), pr = parent.map.get(fp);
    const hs = h ? h.sha : null, ps = pt ? pt.sha : null, rs = pr ? pr.sha : null;
    if (hs !== ps) { conflicts.push(fp); continue; }       // файл менялся после патча
    if (hs === rs) continue;                                // уже совпадает с версией до патча
    entries.push({ path: fp, mode: (pr && pr.mode) || "100644", type: "blob", sha: rs });   // sha: null удаляет файл, созданный патчем
    if (/^(?:css|js)\/[^/]+\.(?:css|js)$/i.test(fp)) assets.push(fp);
  }

  if (touchIndex) {
    const hI = head.map.get("index.html"), pI = patched.map.get("index.html"), rI = parent.map.get("index.html");
    let restoredWhole = false;
    if (hI && pI && rI) {
      const norm = s => s.replace(/\?v=\d+/g, "?v=0");
      const [pText, rText] = await Promise.all([ghBlobText(env, repo, pI.sha), ghBlobText(env, repo, rI.sha)]);
      if (norm(pText) !== norm(rText)) {
        // патч менял сам index.html, а не только ?v=
        if (hI.sha !== pI.sha) conflicts.push("index.html");
        else { entries.push({ path: "index.html", mode: rI.mode || "100644", type: "blob", sha: rI.sha }); restoredWhole = true; }
      }
    }
    if (!restoredWhole && hI && assets.length) {
      // index.html остаётся текущим, но у откатываемых файлов поднимается ?v=, чтобы Telegram не держал в кэше версию патча
      const b = bumpAssetVersions(await ghBlobText(env, repo, hI.sha), assets);
      if (b.bumped > 0) {
        const blob = await ghApi(env, "POST", `/repos/${repo}/git/blobs`, { content: b.text, encoding: "utf-8" });
        if (!blob.ok || !blob.data || !blob.data.sha) throw new Error("Не удалось загрузить index.html (HTTP " + blob.status + ")");
        entries.push({ path: "index.html", mode: (hI && hI.mode) || "100644", type: "blob", sha: blob.data.sha });
      }
    }
  }

  if (conflicts.length) {
    return { status: 409, body: { error: "Откат невозможен: эти файлы менялись после патча — " + conflicts.join(", ") + ". Сначала откатите более поздние патчи или исправьте файлы вручную.", conflicts } };
  }
  if (!entries.length) return { status: 400, body: { error: "Нечего откатывать: файлы уже совпадают с версией до патча" } };

  const tree = await ghApi(env, "POST", `/repos/${repo}/git/trees`, { base_tree: head.treeSha, tree: entries });
  if (!tree.ok || !tree.data || !tree.data.sha) throw new Error("Не удалось собрать дерево отката (HTTP " + tree.status + ")");
  const rev = await ghApi(env, "POST", `/repos/${repo}/git/commits`, { message: "revert: " + row.message, tree: tree.data.sha, parents: [headSha] });
  if (!rev.ok || !rev.data || !rev.data.sha) throw new Error("Не удалось создать коммит отката");
  const upd = await ghApi(env, "PATCH", `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: rev.data.sha, force: false });
  if (!upd.ok) throw new Error("Не удалось обновить ветку " + branch + " — возможно, она успела измениться");
  return { status: 200, commit_sha: rev.data.sha, head_sha: headSha };
}
