// Site için saf yardımcı fonksiyonlar (DOM/ ağ yok) — GitHub Pages arşiv arayüzü.

const LOG_PATH_RE = /^chatlogs\/([^/]+)\/(\d{4})\/(\d{2})\/(\d{2})\/(messages\.json|(\d{2})\.jsonl)$/;
const AUX_PATH_RE = /^chatlogs\/([^/]+)\/(\d{4})\/(\d{2})\/(\d{2})\/(deletions\.jsonl|moderation\.json)$/;
const RAW_BASE = "https://raw.githubusercontent.com/codemircan/kick-chatlog-archive/master/";

/**
 * chatlogs/<kanal>/<yıl>/<ay>/<gun>/(messages.json|<hh>.jsonl) yolunu ayrıştırır.
 * @param {string} path
 * @returns {{channel: string, date: string, hour?: string}|null} date biçimi YYYY-MM-DD; eşleşme yoksa null
 */
export function parseLogPath(path) {
  const m = LOG_PATH_RE.exec(path);
  if (!m) return null;
  const [, channel, year, month, day, , hour] = m;
  return hour
    ? { channel, date: `${year}-${month}-${day}`, hour }
    : { channel, date: `${year}-${month}-${day}` };
}

/**
 * GitHub ağaç API yanıtından gün/saat dosyalarını çıkarır, yeni→eski sıralar.
 * @param {{truncated?: boolean, tree: Array<{path: string, size?: number}>}} treeResponse
 * @returns {Array<{channel: string, date: string, hour?: string, path: string, size: number}>}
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
  return files.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    const ha = a.hour ?? "";
    const hb = b.hour ?? "";
    return ha < hb ? 1 : ha > hb ? -1 : 0;
  });
}

/**
 * Ağaç yanıtından günlük yardımcı dosyaları (deletions.jsonl, moderation.json) çıkarır.
 * @param {{tree: Array<{path: string}>}} treeResponse
 * @returns {Map<string, {deletionsPath?: string, moderationPath?: string}>} anahtar: `${channel}|${date}`
 */
export function extractAuxFiles(treeResponse) {
  const map = new Map();
  for (const entry of treeResponse?.tree ?? []) {
    const m = AUX_PATH_RE.exec(entry.path);
    if (!m) continue;
    const [, channel, year, month, day, name] = m;
    const key = `${channel}|${year}-${month}-${day}`;
    if (!map.has(key)) map.set(key, {});
    const item = map.get(key);
    if (name === "deletions.jsonl") item.deletionsPath = entry.path;
    else if (name === "moderation.json") item.moderationPath = entry.path;
  }
  return map;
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
 * ISO zaman damgasını veya HH:MM:SS metnini UTC HH:MM olarak biçimlendirir (asla yerel saat).
 * @param {string} iso
 * @returns {string}
 */
export function formatTime(iso) {
  if (typeof iso === "string" && /^\d{2}:\d{2}(:\d{2})?$/.test(iso)) {
    return iso.slice(0, 5);
  }
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * Ham log metnini (JSON dizisi veya satır başı JSONL) girdi dizisine çevirir.
 * @param {string} text
 * @returns {Array}
 */
export function parseLogText(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    if (parsed.length > 0 && typeof parsed[0] === "string") {
      return [parsed]; // Tek satırlık JSONL tuple'ı
    }
    return parsed;
  } catch {
    const items = [];
    for (const line of trimmed.split("\n")) {
      const l = line.trim();
      if (!l) continue;
      items.push(JSON.parse(l));
    }
    return items;
  }
}

/**
 * İçerik yalnızca '*' karakterlerinden oluşuyorsa true döner (sansür/gizlenmiş içerik).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isStarredContent(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  return trimmed.length > 0 && /^\*+$/.test(trimmed);
}

/**
 * Saniye cinsinden süreyi okunabilir Türkçe kısaltmaya çevirir (600 → "10dk").
 * @param {unknown} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return "";
  const s = Math.round(n);
  if (s < 60) return `${s}sn`;
  if (s < 3600) return `${Math.round(s / 60)}dk`;
  if (s < 86400) return `${Math.round(s / 3600)}sa`;
  return `${Math.round(s / 86400)}g`;
}

/**
 * Arşivdeki bir mesaj girdisini (kompakt tuple veya eski obje) standart
 * mesaj objesine çevirir.
 *
 * @param {Array|object} entry
 * @param {{channel?: string, date?: string}} [ctx]
 * @returns {{channel: string, user: string, message: string, timestamp: string, reply: string|null}}
 */
export function normalizeStoredMessage(entry, { channel, date } = {}) {
  if (Array.isArray(entry)) {
    const [time, user, message, reply, meta] = entry;
    const timestamp =
      typeof time === "string" && /^\d{2}:\d{2}:\d{2}$/.test(time) && date
        ? `${date}T${time}.000Z`
        : String(time ?? "");
    const out = {
      channel: channel ?? "",
      user: String(user ?? "unknown"),
      message: String(message ?? ""),
      timestamp,
      reply: typeof reply === "string" && reply.length > 0 ? reply : null,
    };
    if (meta && typeof meta === "object") {
      if (typeof meta.id === "string" && meta.id.length > 0) out.id = meta.id;
      if (meta.deleted === true) out.deleted = true;
      if (typeof meta.deletedAt === "string") out.deletedAt = meta.deletedAt;
      if (typeof meta.deletedBy === "string") out.deletedBy = meta.deletedBy;
      if (meta.banned !== undefined && meta.banned !== null && meta.banned !== false) out.banned = meta.banned;
      if (meta.moderation && typeof meta.moderation === "object") out.moderation = meta.moderation;
    }
    return out;
  }
  const out = {
    ...entry,
    channel: entry.channel ?? channel ?? "",
    user: entry.user ?? "unknown",
    message: entry.message ?? "",
    timestamp: entry.timestamp ?? entry.ts ?? "",
    reply: entry.reply ?? null,
  };
  if (!out.moderation && entry.type && ["delete", "timeout", "ban", "unban"].includes(entry.type)) {
    out.kind = "event";
    out.moderation = {
      type: entry.type,
      mod: entry.mod ?? entry.moderator ?? null,
      duration: entry.duration ?? null,
      expiresAt: entry.expiresAt ?? null,
      ts: entry.ts ?? entry.timestamp ?? null,
    };
  }
  return out;
}

/**
 * Mesaj için gösterilecek moderasyon chip listesini üretir.
 * @param {object} msg
 * @returns {Array<{kind: string, label: string, tooltip: string}>}
 */
export function getModerationBadges(msg) {
  const badges = [];
  const modObj = msg?.moderation;
  const formatTip = (parts) => parts.filter(Boolean).join(" · ");

  if (msg?.deleted === true || modObj?.type === "delete") {
    const who = msg?.deletedBy ?? modObj?.mod;
    const when = msg?.deletedAt ?? modObj?.ts;
    badges.push({
      kind: "delete",
      label: "SİLİNDİ",
      tooltip: formatTip([who ? `Mod: ${who}` : null, when ? `Zaman: ${when}` : null]) || "Mesaj silindi",
    });
  }
  if (modObj?.type === "timeout") {
    const dur = formatDuration(modObj.duration);
    badges.push({
      kind: "timeout",
      label: dur ? `TIMEOUT ${dur}` : "TIMEOUT",
      tooltip: formatTip([
        modObj.mod ? `Mod: ${modObj.mod}` : null,
        dur ? `Süre: ${dur}` : null,
        modObj.expiresAt ? `Bitiş: ${modObj.expiresAt}` : null,
        modObj.ts ? `Zaman: ${modObj.ts}` : null,
      ]) || "Kullanıcı susturuldu",
    });
  } else if (modObj?.type === "ban" || msg?.banned === true) {
    badges.push({
      kind: "ban",
      label: "BAN",
      tooltip: formatTip([
        modObj?.mod ? `Mod: ${modObj.mod}` : null,
        modObj?.ts ? `Zaman: ${modObj.ts}` : null,
      ]) || "Kullanıcı kalıcı banlandı",
    });
  } else if (modObj?.type === "unban") {
    badges.push({
      kind: "unban",
      label: "BAN KALKTI",
      tooltip: formatTip([
        modObj.mod ? `Mod: ${modObj.mod}` : null,
        modObj.ts ? `Zaman: ${modObj.ts}` : null,
      ]) || "Ban kaldırıldı",
    });
  }
  if (isStarredContent(msg?.message)) {
    badges.push({
      kind: "hidden",
      label: "GİZLENDİ",
      tooltip: "İçerik yıldızlarla gizlenmiş",
    });
  }
  return badges;
}

const TYPE_ALIASES = {
  silindi: "delete",
  deleted: "delete",
  delete: "delete",
  timeout: "timeout",
  ban: "ban",
  unban: "unban",
};

/**
 * Arama sorgusundan `type:...` ve `mod:...` operatörlerini ayırır; kalan metni korur.
 * @param {string} raw
 * @returns {{text: string, type: string, mod: string}}
 */
export function parseSearchQuery(raw) {
  let type = "";
  let mod = "";
  const rest = [];
  for (const token of String(raw ?? "").trim().split(/\s+/)) {
    if (!token) continue;
    const lower = token.toLowerCase();
    if (lower.startsWith("type:")) {
      const val = TYPE_ALIASES[lower.slice(5)];
      if (val) {
        type = val;
        continue;
      }
    } else if (lower.startsWith("mod:") && token.length > 4) {
      mod = lower.slice(4);
      continue;
    }
    rest.push(token);
  }
  return { text: rest.join(" "), type, mod };
}

/**
 * Mesajın moderasyon türüyle eşleşip eşleşmediğini kontrol eder.
 * @param {object} msg
 * @param {string} type - delete | timeout | ban | unban
 * @returns {boolean}
 */
export function matchesModerationType(msg, type) {
  if (!type) return true;
  if (type === "delete") return msg?.deleted === true || msg?.moderation?.type === "delete";
  if (type === "timeout") return msg?.moderation?.type === "timeout";
  if (type === "ban") return msg?.moderation?.type === "ban" || msg?.banned === true;
  if (type === "unban") return msg?.moderation?.type === "unban";
  return true;
}

/**
 * Birleşik arama + moderasyon filtresi.
 * @param {object} msg
 * @param {{text: string, type: string, mod: string}} parsedQuery
 * @param {{onlyModeration?: boolean, modType?: string}} [filters]
 * @returns {boolean}
 */
export function matchesSearch(msg, parsedQuery, { onlyModeration = false, modType = "" } = {}) {
  const badges = getModerationBadges(msg);
  if (onlyModeration && badges.length === 0 && msg?.kind !== "event") return false;
  const effectiveType = modType || parsedQuery.type;
  if (effectiveType && !matchesModerationType(msg, effectiveType)) return false;
  if (parsedQuery.mod) {
    const modName = String(msg?.moderation?.mod ?? msg?.deletedBy ?? "").toLowerCase();
    if (!modName.includes(parsedQuery.mod)) return false;
  }
  if (parsedQuery.text) {
    return matchesQuery(msg, parsedQuery.text);
  }
  return true;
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

/**
 * Bayt bütçeli LRU önbellek. `get` baytağırlığını yeniler (MRU),
 * `set` bütçe aşıldığında en az kullanılanı bırakır; bütçe hiçbir şeye
 * yetmezse tek öğe kuralı: yeni öğe yine de eklenir (diğerleri silinir).
 * @param {{maxBytes: number}} options
 * @returns {{get: (key: string) => any, set: (key: string, value: any, bytes: number) => void, totalBytes: number}}
 */
export function createByteCache({ maxBytes }) {
  const store = new Map(); // insertion order = LRU sırası (eski → yeni)
  let usedBytes = 0;
  return {
    get(key) {
      const entry = store.get(key);
      if (entry === undefined) return undefined;
      store.delete(key);       // tazele: MRU sona taşınır
      store.set(key, entry);
      return entry.value;
    },
    set(key, value, bytes) {
      const prev = store.get(key);
      if (prev !== undefined) usedBytes -= prev.bytes; // aynı key: eski katkıyı çıkar
      usedBytes += bytes;
      store.delete(key);
      // bütçe aşılırsa baştan (en eski) sil; döngü boşalmadan bitse bile yeni öğe eklenir
      while (store.size > 0 && usedBytes > maxBytes) {
        const oldest = store.keys().next().value;
        usedBytes -= store.get(oldest).bytes;
        store.delete(oldest);
      }
      store.set(key, { value, bytes });
    },
    get totalBytes() {
      return usedBytes;
    },
  };
}

/**
 * Tree önbellek girdisinin taze olup olmadığını kararlaştırır (saf).
 * @param {{ts: number}|null} entry `localStorage` girdisi `{etag, ts, files}` ya da null
 * @param {number} now şu anki epoch ms
 * @param {number} ttlMs tazelik süresi (ms) — örn. 600_000 = 10 dk
 * @returns {boolean} giriş varsa ve `now - ts` ttl içindeyse true
 */
export function isTreeCacheFresh(entry, now, ttlMs) {
  return entry != null &&
    typeof entry.ts === "number" &&
    now - entry.ts < ttlMs;
}

const SEARCH_BATCH_SIZE = 8;

/**
 * Arşiv dosyalarının tamamı üzerinde akışlı (streaming) arama.
 *
 * Dosyalar yeni→eski sırayla `SEARCH_BATCH_SIZE`'lık partilere bölünür; her
 * parti `Promise.all` ile paralel çekilir (eşzamanlılık hiçbir zaman partiyi
 * aşmaz) ve tamamlandığında **bir kez** yield edilir — sonuçlar kademeli akar,
 * tüm arama birikmez. `channel` filtresi `start`'tan ÖNCE uygulanır.
 *
 * - Ham metin bayt bütçeli `cache`'te saklanır; yield edilen sonuçta yalnız
 *   `matches` vardır (mesajlar dosyanın `channel`/`date` alanlarıyla zenginleştirilir).
 * - Dosya başına fetch/JSON parse hatası `errors`'a eklenir, tarama sürer.
 * - `signal.aborted` ise yeni fetch yapılmaz; parti sonunda (yield'ten ÖNCE)
 *   `name === "AbortError"` fırlatılır.
 * - `start`, süzülmüş listedeki ilk `start` dosyayı atlar (kesintiden devam);
 *   `done` atlanan dosyaları da sayar, `total` süzülmüş listenin uzunluğudur.
 *
 * @param {Array<{channel: string, date: string, path: string, size: number}>} files `extractLogFiles` çıktısı (zaten yeni→eski)
 * @param {{query: string, channel?: string, fetchJson: (url: string, opts?: object) => Promise<string>, cache: ReturnType<typeof createByteCache>, signal?: AbortSignal, start?: number, onProgress?: (p: {done: number, total: number}) => void}} options
 * @returns {AsyncGenerator<{matches: object[], done: number, total: number, errors: number}>} her yield bir partinin sonucu
 */
export async function* searchAll(
  files,
  { query, channel, onlyModeration = false, modType = "", fetchJson, cache, signal, start = 0, onProgress }
) {
  const filtered = channel == null ? files : files.filter((f) => f.channel === channel);
  const targets = filtered.slice(start); // channel süzgeci ÖNCE, start SONRA
  const total = filtered.length;
  const parsedQuery = parseSearchQuery(query);
  const encoder = new TextEncoder();
  let done = start;
  let errors = 0;

  /** Tek dosyayı önbellekten okur ya da çeker, eşleşen mesajları döner; hata → null. */
  const loadMatches = async (file) => {
    try {
      let text = cache.get(file.path);
      if (text === undefined) {
        text = await fetchJson(buildRawUrl(file.path), { signal });
        cache.set(file.path, text, encoder.encode(text).length);
      }
      return parseLogText(text)
        .map((entry) => ({
          ...normalizeStoredMessage(entry, { channel: file.channel, date: file.date }),
          date: file.date,
        }))
        .filter((m) => matchesSearch(m, parsedQuery, { onlyModeration, modType }));
    } catch {
      return null; // fetch/parse hatası: dosya hata sayılır, parti devam eder
    }
  };

  for (let i = 0; i < targets.length; i += SEARCH_BATCH_SIZE) {
    if (signal?.aborted) throw abortError(); // yeni fetch yok
    const batch = targets.slice(i, i + SEARCH_BATCH_SIZE);
    const results = await Promise.all(batch.map(loadMatches));
    if (signal?.aborted) throw abortError(); // henüz hiçbir şey yield edilmedi
    const matches = [];
    for (const r of results) {
      if (r === null) errors++;
      else matches.push(...r);
    }
    done += batch.length;
    onProgress?.({ done, total });
    yield { matches, done, total, errors };
  }
}

/**
 * AbortSignal için standart biçimli hata (`err.name === "AbortError"`).
 * @returns {Error}
 */
function abortError() {
  const err = new Error("İptal edildi (AbortError)");
  err.name = "AbortError";
  return err;
}
