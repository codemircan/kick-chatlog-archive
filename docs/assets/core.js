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

/**
 * HTML özel karakterlerini kaçışlar (& < > ").
 * @param {string} s
 * @returns {string}
 */
function escapeHtml(s) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Mesajın user/message/reply alanlarında (reply null değilse) büyük/küçük harf duyarsız arama.
 * @param {{user: string, message: string, reply?: string|null}} msg
 * @param {string} query
 * @returns {boolean}
 */
export function matchesQuery(msg, query) {
  const q = query.toLowerCase();
  return [msg.user, msg.message, msg.reply].some(
    (v) => v != null && v.toLowerCase().includes(q)
  );
}

/**
 * Metni HTML kaçışlar ve query eşleşmelerini <mark> ile sarar.
 * Eşleşme birebir (literal) aranır — regex joker karakterleri yok; arama kaçıştan ÖNCE yapılır.
 * @param {string} text
 * @param {string} query
 * @returns {string}
 */
export function highlightHtml(text, query) {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const ranges = [];
  if (lowerQuery !== "") {
    for (let i = lowerText.indexOf(lowerQuery); i !== -1;
      i = lowerText.indexOf(lowerQuery, i + lowerQuery.length)) {
      ranges.push([i, i + lowerQuery.length]);
    }
  }
  let out = "";
  let pos = 0;
  for (const [start, end] of ranges) {
    out += escapeHtml(text.slice(pos, start)) +
      "<mark>" + escapeHtml(text.slice(start, end)) + "</mark>";
    pos = end;
  }
  return out + escapeHtml(text.slice(pos));
}
