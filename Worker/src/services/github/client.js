import { decoder } from "../../core/http.js";

export function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return decoder.decode(bytes);
}

export function ghHeaders(env) {
  const h = {
    "User-Agent": "veyra-ai-worker",
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (env.GITHUB_TOKEN) h.Authorization = "Bearer " + env.GITHUB_TOKEN;
  return h;
}

export async function ghApi(env, method, path, body) {
  const init = { method, headers: ghHeaders(env) };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch("https://api.github.com" + path, init);
  let data = null;
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
}

export async function fetchRepoFileText(env, repo, branch, filePath) {
  const encPath = filePath.split("/").map(encodeURIComponent).join("/");
  if (env.GITHUB_TOKEN) {
    const r = await ghApi(env, "GET", `/repos/${repo}/contents/${encPath}?ref=${encodeURIComponent(branch)}`);
    if (r.status === 404) return { exists: false, content: "" };
    if (!r.ok || !r.data) throw new Error(`GitHub не отдал ${filePath} (HTTP ${r.status})`);
    if (typeof r.data.content === "string") {
      return { exists: true, content: decodeBase64Utf8(r.data.content) };
    }
    if (r.data.download_url) {
      const dr = await fetch(r.data.download_url, { headers: ghHeaders(env) });
      if (dr.ok) return { exists: true, content: await dr.text() };
    }
    throw new Error(`Не удалось прочитать ${filePath}`);
  }
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encPath}?t=${Date.now()}`;
  const res = await fetch(rawUrl, { headers: { "User-Agent": "veyra-ai-worker" } });
  if (res.status === 404) return { exists: false, content: "" };
  if (!res.ok) throw new Error(`Не удалось прочитать ${filePath} (HTTP ${res.status})`);
  return { exists: true, content: await res.text() };
}

/* Дерево файлов коммита: путь → {sha, mode} */
export async function ghTreeMap(env, repo, commitSha) {
  const c = await ghApi(env, "GET", `/repos/${repo}/git/commits/${commitSha}`);
  if (!c.ok || !c.data || !c.data.tree) throw new Error("Не удалось прочитать коммит " + String(commitSha).slice(0, 7));
  const t = await ghApi(env, "GET", `/repos/${repo}/git/trees/${c.data.tree.sha}?recursive=1`);
  if (!t.ok || !t.data || !Array.isArray(t.data.tree)) throw new Error("Не удалось прочитать дерево коммита " + String(commitSha).slice(0, 7));
  if (t.data.truncated) throw new Error("Дерево репозитория слишком большое для отката");
  const map = new Map();
  for (const e of t.data.tree) if (e.type === "blob") map.set(e.path, { sha: e.sha, mode: e.mode });
  return { treeSha: c.data.tree.sha, map };
}

export async function ghBlobText(env, repo, sha) {
  const r = await ghApi(env, "GET", `/repos/${repo}/git/blobs/${sha}`);
  if (!r.ok || !r.data || typeof r.data.content !== "string") throw new Error("Не удалось прочитать файл из GitHub");
  return decodeBase64Utf8(r.data.content);
}
