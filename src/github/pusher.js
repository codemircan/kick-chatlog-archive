// Faz 6: GitHub Push — Octokit ile dosya oluşturma/güncelleme.
//
// GitHub Contents API: PUT /repos/{owner}/{repo}/contents/{path}
//   - content base64 (UTF-8) olmalı
//   - dosya zaten varsa `sha` gönderilmeli (güncelleme)
//
// Repo yolu: chatlogs/<username>/<yyyy>/<mm>/<dd>/<file>

import { createHash } from "node:crypto";
import { Octokit } from "octokit";

const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Repo içi log dosya yolunu üretir.
 * Örnek: chatlogs/xqc/2026/12/03/messages.json
 *
 * @param {string} channel - streamer kullanıcı adı
 * @param {string|Date} timestamp - hangi gün (UTC türetilir)
 * @param {string} fileName - messages.json | messages.md
 * @returns {string}
 * @throws {Error} geçersiz channel/timestamp/fileName
 */
export function buildRepoPath(channel, timestamp, fileName) {
  if (typeof channel !== "string" || !PATH_SEGMENT_RE.test(channel) || channel === "." || channel === "..") {
    throw new Error(`Geçersiz kanal adı: ${JSON.stringify(channel)}`);
  }
  if (typeof fileName !== "string" || !PATH_SEGMENT_RE.test(fileName)) {
    throw new Error(`Geçersiz dosya adı: ${JSON.stringify(fileName)}`);
  }
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Geçersiz timestamp: ${JSON.stringify(timestamp)}`);
  }
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `chatlogs/${channel}/${year}/${month}/${day}/${fileName}`;
}

/**
 * Commit mesajı üretir: `chatlogs: username - YYYY-MM-DD`
 *
 * @param {string} channel
 * @param {string|Date} timestamp - gün (UTC)
 * @returns {string}
 */
export function buildCommitMessage(channel, timestamp) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Geçersiz timestamp: ${JSON.stringify(timestamp)}`);
  }
  const dateStr = date.toISOString().substring(0, 10);
  return `chatlogs: ${channel} - ${dateStr}`;
}

/**
 * Metni UTF-8 base64'e çevirir.
 * @param {string} content
 * @returns {string}
 */
export function toBase64(content) {
  if (typeof content !== "string") {
    throw new Error("content bir string olmalı");
  }
  return Buffer.from(content, "utf-8").toString("base64");
}

/**
 * Yol parametresini doğrular (path traversal koruması).
 * Kontrol alt dizi ("..") değil SEGMENT bazlı yapılır: "a..b" gibi
 * geçerli adlar reddedilmez, "."/".." segmentleri reddedilir.
 *
 * @param {string} path
 * @throws {Error}
 */
function assertValidPath(path) {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("path bir string olmalı");
  }
  if (path.startsWith("/") || path.includes("\\")) {
    throw new Error(`Geçersiz repo yolu: ${JSON.stringify(path)}`);
  }
  const segments = path.split("/");
  if (segments.some((s) => s === "." || s === ".." || !PATH_SEGMENT_RE.test(s))) {
    throw new Error(`Geçersiz repo yolu: ${JSON.stringify(path)}`);
  }
}

/**
 * Octokit hatasını açıklayıcı Türkçe hataya çevirir.
 * Orijinal hata `cause` olarak saklanır.
 *
 * @param {Error & {status?: number, response?: object}} err
 * @returns {Error}
 */
function mapError(err) {
  const status = err?.status;
  const headers = err?.response?.headers ?? {};
  let mapped;

  if (status === 401) {
    mapped = new Error("GitHub token geçersiz veya yetkisiz (401)");
  } else if (status === 403 && String(headers["x-ratelimit-remaining"]) === "0") {
    const reset = headers["x-ratelimit-reset"];
    const when = reset
      ? new Date(Number(reset) * 1000).toISOString()
      : "bilinmiyor";
    mapped = new Error(`GitHub rate limit aşıldı (403). Sıfırlanma: ${when}`);
  } else if (status === 403) {
    mapped = new Error(`GitHub erişim reddedildi (403): ${err.message}`);
  } else if (status === 404) {
    mapped = new Error(`Repo veya dosya bulunamadı (404): ${err.message}`);
  } else if (status === 409) {
    mapped = new Error(`Çakışma (409): dosya eşzamanlı değiştirilmiş olabilir — tekrar deneyin`);
  } else if (status === 422) {
    mapped = new Error(`Doğrulama hatası (422): ${err.message}`);
  } else {
    mapped = new Error(`GitHub API hatası${status ? ` (${status})` : ""}: ${err.message}`);
  }
  mapped.cause = err;
  return mapped;
}

/**
 * Uzak dosyanın metnini okur.
 * Contents API büyük dosyalarda (>1 MB) içerik döndürmez → Git Blob API'ye düşülür.
 *
 * @param {object} client
 * @param {string} owner
 * @param {string} repo
 * @param {string} path
 * @param {{sha?: string, content?: string, encoding?: string}} data
 * @returns {Promise<string>}
 */
async function readRemoteContent(client, owner, repo, path, data) {
  if (data?.encoding === "base64" && typeof data.content === "string" && data.content.length > 0) {
    return Buffer.from(data.content, "base64").toString("utf-8");
  }
  if (data?.sha) {
    let blob;
    try {
      ({ data: blob } = await client.request("GET /repos/{owner}/{repo}/git/blobs/{sha}", {
        owner,
        repo,
        sha: data.sha,
      }));
    } catch (err) {
      throw mapError(err);
    }
    if (blob?.encoding === "base64" && typeof blob.content === "string") {
      return Buffer.from(blob.content, "base64").toString("utf-8"); // boş dosya da geçerli
    }
  }
  throw new Error(`Uzak dosya içeriği okunamadı (${path})`);
}

/**
 * JSON array metnini ayrıştırır; bozuksa birleştirmeyi reddeder
 * (uzak dosya asla ezilmez — hata fırlatılır).
 *
 * @param {string} text
 * @param {string} side - "uzak" | "yerel"
 * @returns {object[]}
 */
function parseJsonArray(text, side) {
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error("array değil");
    return parsed;
  } catch (err) {
    throw new Error(`messages.json ${side} tarafı geçersiz, birleştirilemedi: ${err.message}`);
  }
}

/**
 * Çoklu birleşim (multiset union): her mesaja ait örnek sayısı
 * max(uzak, yerel) olur — ne uzaktaki ne de yereldeki kaybolur,
 * ne de çoğaltılır.
 *
 * @param {object[]} remote
 * @param {object[]} local
 * @returns {object[]}
 */
function messageKey(m) {
  if (Array.isArray(m)) {
    const [t, u, msg, r] = m;
    return JSON.stringify([t ?? "", u ?? "", msg ?? "", r ?? null]);
  }
  if (m && typeof m === "object") {
    const ts =
      typeof m.timestamp === "string" && m.timestamp.length >= 19
        ? m.timestamp.substring(11, 19)
        : (m.timestamp ?? "");
    return JSON.stringify([ts, m.user ?? "", m.message ?? "", m.reply ?? null]);
  }
  return JSON.stringify(m);
}

function entryId(m) {
  if (Array.isArray(m)) {
    const id = m[4]?.id;
    return typeof id === "string" && id.length > 0 ? id : null;
  }
  if (m && typeof m === "object") {
    return typeof m.id === "string" && m.id.length > 0 ? m.id : null;
  }
  return null;
}

function entryMeta(m) {
  if (Array.isArray(m)) return m[4] ?? null;
  return m && typeof m === "object" ? m : null;
}

function mergeDeletedMeta(target, srcMeta) {
  if (!srcMeta || srcMeta.deleted !== true) return false;
  if (Array.isArray(target)) {
    const cur = target[4] ?? {};
    if (cur.deleted === true && cur.deletedAt === srcMeta.deletedAt) return false;
    target[4] = {
      ...cur,
      deleted: true,
      ...(srcMeta.deletedAt ? { deletedAt: srcMeta.deletedAt } : {}),
      ...(srcMeta.deletedBy ? { deletedBy: srcMeta.deletedBy } : {}),
    };
    return true;
  }
  if (target && typeof target === "object") {
    if (target.deleted === true && target.deletedAt === srcMeta.deletedAt) return false;
    target.deleted = true;
    if (srcMeta.deletedAt) target.deletedAt = srcMeta.deletedAt;
    if (srcMeta.deletedBy) target.deletedBy = srcMeta.deletedBy;
    return true;
  }
  return false;
}

function unionMessages(remote, local) {
  const counts = new Map();
  const byId = new Map();
  const merged = remote.map((m) => (Array.isArray(m) ? [...m] : m && typeof m === "object" ? { ...m } : m));
  let mutated = false;

  for (const m of merged) {
    const id = entryId(m);
    if (id) {
      byId.set(id, m);
    } else {
      const k = messageKey(m);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const localSeen = new Map();
  for (const m of local) {
    const id = entryId(m);
    if (id) {
      const existing = byId.get(id);
      if (existing) {
        if (mergeDeletedMeta(existing, entryMeta(m))) mutated = true;
        continue;
      }
      byId.set(id, m);
      merged.push(m);
      continue;
    }
    const k = messageKey(m);
    const seen = localSeen.get(k) ?? 0;
    localSeen.set(k, seen + 1);
    const remoteCount = counts.get(k) ?? 0;
    if (seen >= remoteCount) {
      // bu örneğin uzakta karşılığı yok → ekle
      merged.push(m);
      counts.set(k, remoteCount + 1);
    }
  }
  merged._mutated = mutated;
  return merged;
}

/**
 * messages.json birleşimi: uzak ∪ yerel (çoklu birleşim), sıkıştırılmış (minify) JSON.
 *
 * @param {string} remoteText
 * @param {string} localText
 * @returns {string}
 */
function mergeJsonContent(remoteText, localText) {
  const remote = parseJsonArray(remoteText, "uzak");
  const local = parseJsonArray(localText, "yerel");
  const merged = unionMessages(remote, local);
  if (merged.length === remote.length && !merged._mutated) {
    return remoteText; // yerelde yeni mesaj/silme yok → gereksiz PUT atlanır
  }
  return `${JSON.stringify(merged)}\n`;
}

/** Metni satırlara böler (trailing newline artefactı hariç). */
function splitLines(text) {
  if (text === "") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * messages.md birleşimi: uzak satırlar korunur, yereldeki yeni satırlar
 * eklenir (aynı satırdan max örnek sayısı).
 *
 * @param {string} remoteText
 * @param {string} localText
 * @returns {string}
 */
function mergeMarkdownContent(remoteText, localText) {
  const remoteLines = splitLines(remoteText);
  const counts = new Map();
  for (const line of remoteLines) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const merged = [...remoteLines];
  const localSeen = new Map();
  for (const line of splitLines(localText)) {
    const seen = localSeen.get(line) ?? 0;
    localSeen.set(line, seen + 1);
    const remoteCount = counts.get(line) ?? 0;
    if (seen >= remoteCount) {
      merged.push(line);
      counts.set(line, remoteCount + 1);
    }
  }
  return merged.length > 0 ? `${merged.join("\n")}\n` : "";
}

/**
 * Dosya adına göre uzak + yerel içeriği birleştirir.
 * messages.json / messages.md birleştirilir; diğer dosyalar yerel
 * içerikle devam eder (içerik aynıysa skip yine de uygulanır).
 *
 * @param {string} path
 * @param {string} remoteText
 * @param {string} localText
 * @returns {string}
 */
function mergeJsonLinesContent(remoteText, localText) {
  const remoteLines = splitLines(remoteText);
  const counts = new Map();
  const seenIds = new Set();
  for (const line of remoteLines) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
    try {
      const parsed = JSON.parse(line);
      const id = entryId(parsed);
      if (id) seenIds.add(id);
    } catch {
      // JSON olmayan satır
    }
  }
  const merged = [...remoteLines];
  const localSeen = new Map();
  for (const line of splitLines(localText)) {
    let id = null;
    try {
      id = entryId(JSON.parse(line));
    } catch {
      // yoksay
    }
    if (id && seenIds.has(id)) continue;
    const seen = localSeen.get(line) ?? 0;
    localSeen.set(line, seen + 1);
    const remoteCount = counts.get(line) ?? 0;
    if (seen >= remoteCount) {
      if (id) seenIds.add(id);
      merged.push(line);
      counts.set(line, remoteCount + 1);
    }
  }
  if (merged.length === remoteLines.length) return remoteText;
  return merged.length > 0 ? `${merged.join("\n")}\n` : "";
}

function mergeContent(path, remoteText, localText) {
  const name = path.split("/").at(-1);
  if (name === "messages.json" || name === "moderation.json") {
    return mergeJsonContent(remoteText, localText);
  }
  if (name.endsWith(".jsonl")) return mergeJsonLinesContent(remoteText, localText);
  if (name === "messages.md") return mergeMarkdownContent(remoteText, localText);
  return localText;
}

/** Git blob SHA-1 hesaplar (uzak tree SHA ile sıfır-ağ karşılaştırması için). */
function gitBlobSha(content) {
  const buf = Buffer.from(content, "utf-8");
  const header = Buffer.from(`blob ${buf.length}\0`, "utf-8");
  return createHash("sha1").update(header).update(buf).digest("hex");
}

/**
 * GitHub pusher oluşturur.
 *
 * @param {object} options
 * @param {string} options.token - GitHub PAT
 * @param {string} options.owner - repo sahibi
 * @param {string} options.repo - repo adı
 * @param {object} [options.octokit] — test için mock (octokit uyumlu: .request)
 * @returns {{ pushFile: Function, pushFiles: Function, getFileSha: Function }}
 * @throws {Error} eksik parametre
 */
export function createPusher({ token, owner, repo, octokit } = {}) {
  if (!token || typeof token !== "string") {
    throw new Error("token gerekli (GitHub PAT)");
  }
  if (!owner || typeof owner !== "string") {
    throw new Error("owner gerekli (repo sahibi)");
  }
  if (!repo || typeof repo !== "string") {
    throw new Error("repo gerekli (repo adı)");
  }

  const client = octokit ?? new Octokit({ auth: token });

  /**
   * Dosyanın mevcut sha'sını alır. Dosya yoksa null döner.
   * @param {string} path - repo içi yol
   * @returns {Promise<string|null>}
   */
  async function getFileSha(path) {
    assertValidPath(path);
    try {
      const { data } = await client.request("GET /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path,
      });
      return data?.sha ?? null;
    } catch (err) {
      if (err?.status === 404) return null;
      throw mapError(err);
    }
  }

  /**
   * Dosyayı oluşturur veya günceller.
   *
   * Güncelleme öncesi uzak dosya okunur ve birleştirilir:
   *   - messages.json → uzak ∪ yerel (örnek sayısı max)
   *   - messages.md   → uzak satırlar + yerel yeni satırlar
   *   - diğerleri      → yerel içerik
   * Birleşim uzak içerikle aynıysa PUT ATLANIR (`skipped: true`) —
   * böylece GitHub arşivi hiçbir koşulda küçülmez ve boş commit olmaz.
   *
   * @param {string} path - repo içi yol (örn: chatlogs/xqc/2026/12/03/messages.json)
   * @param {string} content - dosya içeriği (UTF-8 metin)
   * @param {string} message - commit mesajı
   * @returns {Promise<{ok: true, path: string, sha: string, commitSha: string, created: boolean, skipped?: boolean}>}
   *   `skipped: true` → uzak içerik zaten güncel, yazım yapılmadı
   * @throws {Error} API/validasyon/birleştirme hatalarında açıklayıcı mesaj
   */
  async function pushFile(path, content, message) {
    assertValidPath(path);
    if (typeof message !== "string" || message.length === 0) {
      throw new Error("message bir string olmalı");
    }
    if (typeof content !== "string") {
      throw new Error("content bir string olmalı");
    }

    // Uzak dosyayı oku (yoksa null → create)
    let remote = null;
    try {
      const { data } = await client.request("GET /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path,
      });
      remote = data ?? null;
    } catch (err) {
      if (err?.status === 404) remote = null;
      else throw mapError(err);
    }

    let finalContent = content;
    if (remote) {
      const remoteText = await readRemoteContent(client, owner, repo, path, remote);
      finalContent = mergeContent(path, remoteText, content);
      if (finalContent === remoteText) {
        // Uzak içerik zaten kapsayıcı → yazma (arşiv küçülmez, commit gerekmez)
        return { ok: true, path, sha: remote.sha ?? "", commitSha: "", created: false, skipped: true };
      }
    }

    const body = toBase64(finalContent);
    try {
      const { data } = await client.request("PUT /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path,
        message,
        content: body,
        ...(remote?.sha ? { sha: remote.sha } : {}),
      });
      return {
        ok: true,
        path,
        sha: data?.content?.sha ?? "",
        commitSha: data?.commit?.sha ?? "",
        created: !remote,
      };
    } catch (err) {
      throw mapError(err);
    }
  }

  /**
   * Birden fazla dosyayı sırayla push eder.
   * İlk hata fırlatılır (kısmi başarı bilgisi hatada `pushed` alanında).
   *
   * @param {Array<{path: string, content: string, message: string}>} files
   * @returns {Promise<Array<{ok: true, path: string, sha: string, commitSha: string, created: boolean}>>}
   */
  async function pushFiles(files) {
    if (!Array.isArray(files)) {
      throw new Error("files bir array olmalı");
    }
    const results = [];
    for (const file of files) {
      try {
        results.push(await pushFile(file.path, file.content, file.message));
      } catch (err) {
        err.pushed = results;
        throw err;
      }
    }
    return results;
  }

  /**
   * Birden fazla dosyayı Git Data API (Blobs → Tree → Commit → Ref) ile
   * TEK bir commit altında toplu push eder (ücretsiz standart GitHub API).
   * Değişmeyen dosyalar atlanır; hiç değişiklik yoksa commit oluşturulmaz.
   *
   * @param {Array<{path: string, content: string}>} files
   * @param {string} message - tek toplu commit mesajı
   * @param {object} [options]
   * @param {string} [options.branch="master"]
   * @returns {Promise<{ok: true, skipped: boolean, commitSha: string, files: Array<{path: string, sha: string, skipped: boolean}>}>}
   */
  async function pushBatch(files, message, options = {}) {
    if (!Array.isArray(files)) {
      throw new Error("files bir array olmalı");
    }
    if (typeof message !== "string" || message.length === 0) {
      throw new Error("message bir string olmalı");
    }
    if (files.length === 0) {
      return { ok: true, skipped: true, commitSha: "", files: [] };
    }
    for (const f of files) {
      assertValidPath(f.path);
      if (typeof f.content !== "string") {
        throw new Error("content bir string olmalı");
      }
    }

    const branch = options.branch ?? "master";
    let baseCommitSha;
    let baseTreeSha;
    const remoteTreeMap = new Map();
    try {
      const { data: refData } = await client.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
        owner,
        repo,
        ref: `heads/${branch}`,
      });
      baseCommitSha = refData.object.sha;

      const { data: commitData } = await client.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
        owner,
        repo,
        commit_sha: baseCommitSha,
      });
      baseTreeSha = commitData.tree.sha;

      const { data: treeData } = await client.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
        owner,
        repo,
        tree_sha: baseTreeSha,
        recursive: "1",
      });
      for (const entry of treeData.tree ?? []) {
        if (entry.type === "blob") {
          remoteTreeMap.set(entry.path, entry.sha);
        }
      }
    } catch (err) {
      throw mapError(err);
    }

    const treeEntries = [];
    const fileResults = [];

    for (const f of files) {
      const remoteSha = remoteTreeMap.get(f.path);
      const normalizedLocal = f.path.endsWith(".jsonl") || f.path.endsWith(".json") || f.path.endsWith(".md")
        ? f.content.replace(/\r\n/g, "\n")
        : f.content;
      let finalContent = normalizedLocal;

      if (remoteSha) {
        if (remoteSha === gitBlobSha(normalizedLocal)) {
          fileResults.push({ path: f.path, sha: remoteSha, skipped: true });
          continue;
        }
        const remoteText = await readRemoteContent(client, owner, repo, f.path, { sha: remoteSha });
        finalContent = mergeContent(f.path, remoteText, normalizedLocal);
        if (finalContent === remoteText) {
          fileResults.push({ path: f.path, sha: remoteSha, skipped: true });
          continue;
        }
      }

      try {
        const { data: blobData } = await client.request("POST /repos/{owner}/{repo}/git/blobs", {
          owner,
          repo,
          content: toBase64(finalContent),
          encoding: "base64",
        });
        treeEntries.push({
          path: f.path,
          mode: "100644",
          type: "blob",
          sha: blobData.sha,
        });
        fileResults.push({ path: f.path, sha: blobData.sha, skipped: false });
      } catch (err) {
        throw mapError(err);
      }
    }

    if (treeEntries.length === 0) {
      return { ok: true, skipped: true, commitSha: "", files: fileResults };
    }

    try {
      const { data: newTree } = await client.request("POST /repos/{owner}/{repo}/git/trees", {
        owner,
        repo,
        base_tree: baseTreeSha,
        tree: treeEntries,
      });
      const { data: newCommit } = await client.request("POST /repos/{owner}/{repo}/git/commits", {
        owner,
        repo,
        message,
        tree: newTree.sha,
        parents: [baseCommitSha],
      });
      await client.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
        owner,
        repo,
        ref: `heads/${branch}`,
        sha: newCommit.sha,
      });
      return {
        ok: true,
        skipped: false,
        commitSha: newCommit.sha,
        files: fileResults,
      };
    } catch (err) {
      throw mapError(err);
    }
  }

  return { pushFile, pushFiles, pushBatch, getFileSha };
}
