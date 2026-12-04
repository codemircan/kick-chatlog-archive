// Site için saf yardımcı fonksiyonlar (DOM/ ağ yok) — GitHub Pages arşiv arayüzü.

const LOG_PATH_RE = /^chatlogs\/([^/]+)\/(\d{4})\/(\d{2})\/(\d{2})\/messages\.json$/;
const RAW_BASE = "https://raw.githubusercontent.com/codemircan/kick-chatlog-archive/master/";

/**
 * chatlogs/<kanal>/<yıl>/<ay>/<gun>/messages.json yolunu ayrıştırır.
 * @param {string} path
 * @returns {{channel: string, date: string}|null} date biçimi YYYY-MM-DD; eşleşme yoksa null
 */
export function parseLogPath(path) {
  const m = LOG_PATH_RE.exec(path);
  if (!m) return null;
  const [, channel, year, month, day] = m;
  return { channel, date: `${year}-${month}-${day}` };
}

/**
 * GitHub ağaç API yanıtından gün dosyalarını çıkarır, yeni→eski sıralar.
 * @param {{truncated?: boolean, tree: Array<{path: string, size?: number}>}} treeResponse
 * @returns {Array<{channel: string, date: string, path: string, size: number}>}
 * @throws {Error} truncated === true ise (liste eksik, manifest gerekir)
 */
export function extractLogFiles(treeResponse) {
  if (treeResponse.truncated === true) {
    throw new Error("Ağaç listesi kırpıldı (truncated) — arşiv çok büyük, manifest çözümü gerekli");
  }
  const files = [];
  for (const entry of treeResponse.tree) {
    const parsed = parseLogPath(entry.path);
    if (parsed) files.push({ ...parsed, path: entry.path, size: entry.size });
  }
  return files.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/**
 * Dosya yolu için ham GitHub içerik URL'si üretir.
 * @param {string} path
 * @returns {string}
 */
export function buildRawUrl(path) {
  return RAW_BASE + path;
}

/**
 * ISO zaman damgasını UTC HH:MM olarak biçimlendirir (asla yerel saat).
 * @param {string} iso
 * @returns {string}
 */
export function formatTime(iso) {
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}
