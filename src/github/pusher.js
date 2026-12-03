// Faz 6: GitHub Push — Octokit ile dosya oluşturma/güncelleme.
//
// GitHub Contents API: PUT /repos/{owner}/{repo}/contents/{path}
//   - content base64 (UTF-8) olmalı
//   - dosya zaten varsa `sha` gönderilmeli (güncelleme)
//
// Repo yolu: chatlogs/<username>/<yyyy>/<mm>/<dd>/<file>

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
 * @param {string} path
 * @throws {Error}
 */
function assertValidPath(path) {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("path bir string olmalı");
  }
  if (path.startsWith("/") || path.includes("\\") || path.includes("..")) {
    throw new Error(`Geçersiz repo yolu: ${JSON.stringify(path)}`);
  }
  const segments = path.split("/");
  if (segments.some((s) => !PATH_SEGMENT_RE.test(s))) {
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
   * @param {string} path - repo içi yol (örn: chatlogs/xqc/2026/12/03/messages.json)
   * @param {string} content - dosya içeriği (UTF-8 metin)
   * @param {string} message - commit mesajı
   * @returns {Promise<{ok: true, path: string, sha: string, commitSha: string, created: boolean}>}
   * @throws {Error} API/validasyon hatalarında açıklayıcı mesaj
   */
  async function pushFile(path, content, message) {
    assertValidPath(path);
    if (typeof message !== "string" || message.length === 0) {
      throw new Error("message bir string olmalı");
    }
    const body = toBase64(content);

    const sha = await getFileSha(path);

    try {
      const { data } = await client.request("PUT /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path,
        message,
        content: body,
        ...(sha ? { sha } : {}),
      });
      return {
        ok: true,
        path,
        sha: data?.content?.sha ?? "",
        commitSha: data?.commit?.sha ?? "",
        created: !sha,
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

  return { pushFile, pushFiles, getFileSha };
}
