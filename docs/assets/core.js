// Site için saf yardımcı fonksiyonlar (DOM/ ağ yok) — GitHub Pages arşiv arayüzü.

const LOG_PATH_RE = /^chatlogs\/([^/]+)\/(\d{4})\/(\d{2})\/(\d{2})\/(messages\.json|(\d{2})\.jsonl)$/;
const AUX_PATH_RE = /^chatlogs\/([^/]+)\/(\d{4})\/(\d{2})\/(\d{2})\/(deletions\.jsonl|moderation\.json|viewers\.jsonl)$/;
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
    else if (name === "viewers.jsonl") item.viewersPath = entry.path;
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

const EMOTE_RE = /\[emote:(\d+):([^\]]+)\]/g;

/**
 * viewers.jsonl satırlarını (["HH:MM", viewerCount]) ayrıştırır.
 * @param {string} text
 * @returns {Array<{time: string, viewerCount: number}>}
 */
export function parseViewerText(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number") {
        out.push({ time: entry[0], viewerCount: entry[1] });
      }
    } catch {
      // bozuk satırı atla
    }
  }
  return out;
}

function median(nums) {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

function toBucketKey(hhmm, bucketMinutes) {
  const m = /^(\d{2}):(\d{2})/.exec(String(hhmm ?? ""));
  if (!m) return null;
  const hh = m[1];
  const mm = Math.floor(Number(m[2]) / bucketMinutes) * bucketMinutes;
  return `${hh}:${String(mm).padStart(2, "0")}`;
}

/**
 * Etkileşim anomalilerini (izleyici sıçraması + düşük aktif chatter oranı) tespit eder.
 * Kesin "bot kanıtı" değil, istatistiksel uyarı üretir.
 *
 * @param {Array<{time: string, uniqueChatters: number, viewerCount: number|null, chatterRate: number|null}>} buckets
 * @returns {Array<{startTime: string, endTime: string, peakViewers: number, minRate: number, baselineRate: number, reason: string}>}
 */
export function detectEngagementAnomalies(buckets, { markers = [] } = {}) {
  const valid = buckets.filter((b) => typeof b.viewerCount === "number" && b.viewerCount >= 50);
  if (valid.length < 3) return [];

  const medViewers = median(valid.map((b) => b.viewerCount));
  const medRate = median(valid.map((b) => b.chatterRate ?? 0));
  const flagged = new Set();

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (typeof b.viewerCount !== "number" || b.viewerCount < 50) continue;
    const rate = b.chatterRate ?? 0;
    const prev = i > 0 ? buckets[i - 1] : null;
    const vsBaseline =
      medViewers > 0 &&
      medRate > 0 &&
      b.viewerCount >= medViewers * 1.8 &&
      rate <= medRate * 0.55;
    const vsPrev =
      prev &&
      typeof prev.viewerCount === "number" &&
      prev.viewerCount >= 50 &&
      b.viewerCount >= prev.viewerCount * 1.6 &&
      rate < 0.6 &&
      rate <= (prev.chatterRate ?? 0) * 0.65;
    if (vsBaseline || vsPrev) flagged.add(i);
  }

  const anomalies = [];
  let cur = null;
  for (let i = 0; i < buckets.length; i++) {
    if (!flagged.has(i)) {
      if (cur) {
        anomalies.push(cur);
        cur = null;
      }
      continue;
    }
    const b = buckets[i];
    const rate = Number((b.chatterRate ?? 0).toFixed(2));
    if (!cur) {
      cur = {
        startTime: b.time,
        endTime: b.time,
        peakViewers: b.viewerCount,
        minRate: rate,
        baselineRate: Number(medRate.toFixed(2)),
      };
    } else {
      cur.endTime = b.time;
      cur.peakViewers = Math.max(cur.peakViewers, b.viewerCount);
      cur.minRate = Math.min(cur.minRate, rate);
    }
  }
  if (cur) anomalies.push(cur);

  return anomalies.map((a) => {
    const overlapping = markers.filter((mk) => mk.bucketTime >= a.startTime && mk.bucketTime <= a.endTime);
    const hasRaid = overlapping.some((mk) => mk.type === "raid");
    const hasMode = overlapping.some((mk) => mk.type === "room_mode");
    const explanation = hasRaid
      ? "bu aralıkta raid kaydedildi (organik sıçrama olabilir)"
      : hasMode
        ? "bu aralıkta oda kısıtlaması (Sub/Emote/Slow) değişti"
        : "olası yapay trafik, raid veya slow-mode";
    return {
      ...a,
      explainedBy: hasRaid ? "raid" : hasMode ? "room_mode" : null,
      reason: `${a.startTime}–${a.endTime} UTC: İzleyici ${a.peakViewers.toLocaleString("en-US")} seviyesine çıktı, aktif chatter oranı %${a.minRate}'e düştü (medyan %${a.baselineRate}) — ${explanation}`,
    };
  });
}

/**
 * Günlük mesajlar ve izleyici örneklemleri üzerinden O(N) analiz özeti üretir.
 *
 * @param {Array<object>} messages
 * @param {Array<{time: string, viewerCount: number}>} [viewerSamples]
 * @param {{bucketMinutes?: number}} [options]
 * @returns {{
 *   totalMessages: number,
 *   uniqueUsers: number,
 *   totalModEvents: number,
 *   peakViewers: number|null,
 *   buckets: Array<{time: string, msgCount: number, uniqueChatters: number, modCount: number, viewerCount: number|null, chatterRate: number|null}>,
 *   topChatters: Array<{user: string, count: number}>,
 *   topEmotes: Array<{id: string, name: string, count: number}>,
 *   anomalies: Array<object>
 * }}
 */
export function computeDayAnalytics(messages, viewerSamples = [], { bucketMinutes = 5 } = {}) {
  const bucketMap = new Map();
  const userCounts = new Map();
  const emoteCounts = new Map();
  const markers = [];
  let totalMessages = 0;
  let totalModEvents = 0;

  const ensureBucket = (key) => {
    if (!bucketMap.has(key)) {
      bucketMap.set(key, { time: key, msgCount: 0, users: new Set(), modCount: 0, viewers: [] });
    }
    return bucketMap.get(key);
  };

  for (const m of messages) {
    const hhmm = formatTime(m.timestamp || m.moderation?.ts || "");
    const key = toBucketKey(hhmm, bucketMinutes);
    const b = key ? ensureBucket(key) : null;

    if (m.kind === "event") {
      const t = m.moderation?.type;
      if (t === "raid") {
        if (key) {
          markers.push({
            type: "raid",
            bucketTime: key,
            time: hhmm,
            label: `RAID +${m.moderation.viewers ?? 0}`,
            tooltip: `${m.user} tarafından raid (+${m.moderation.viewers ?? 0} izleyici)`,
          });
        }
      } else if (t === "room_mode") {
        if (key) {
          const parts = [];
          if (m.moderation.subMode !== null && m.moderation.subMode !== undefined) {
            parts.push(`SUB ${m.moderation.subMode ? "AÇIK" : "KAPALI"}`);
          }
          if (m.moderation.emoteMode !== null && m.moderation.emoteMode !== undefined) {
            parts.push(`EMOTE ${m.moderation.emoteMode ? "AÇIK" : "KAPALI"}`);
          }
          if (m.moderation.slowMode !== null && m.moderation.slowMode !== undefined) {
            parts.push(`SLOW ${m.moderation.slowMode ? "AÇIK" : "KAPALI"}`);
          }
          if (parts.length > 0) {
            markers.push({
              type: "room_mode",
              bucketTime: key,
              time: hhmm,
              label: parts[0],
              tooltip: `${hhmm} UTC · ${parts.join(", ")}`,
            });
          }
        }
      } else {
        totalModEvents++;
        if (b) b.modCount++;
      }
      continue;
    }

    totalMessages++;
    if (m.deleted || m.moderation) totalModEvents++;
    const user = String(m.user ?? "unknown");
    userCounts.set(user, (userCounts.get(user) ?? 0) + 1);
    if (b) {
      b.msgCount++;
      b.users.add(user);
      if (m.deleted || m.moderation) b.modCount++;
    }

    const text = String(m.message ?? "");
    EMOTE_RE.lastIndex = 0;
    let em;
    while ((em = EMOTE_RE.exec(text)) !== null) {
      const eKey = `${em[1]}:${em[2]}`;
      const prev = emoteCounts.get(eKey);
      if (prev) prev.count++;
      else emoteCounts.set(eKey, { id: em[1], name: em[2], count: 1 });
    }
  }

  let peakViewers = null;
  for (const s of viewerSamples) {
    const key = toBucketKey(s.time, bucketMinutes);
    if (!key) continue;
    const b = ensureBucket(key);
    b.viewers.push(s.viewerCount);
    if (peakViewers === null || s.viewerCount > peakViewers) {
      peakViewers = s.viewerCount;
    }
  }

  const buckets = [...bucketMap.values()]
    .sort((a, b) => a.time.localeCompare(b.time))
    .map((b) => {
      const uniqueChatters = b.users.size;
      const viewerCount =
        b.viewers.length > 0
          ? Math.round(b.viewers.reduce((acc, v) => acc + v, 0) / b.viewers.length)
          : null;
      const chatterRate =
        viewerCount != null && viewerCount > 0 ? (uniqueChatters / viewerCount) * 100 : null;
      return {
        time: b.time,
        msgCount: b.msgCount,
        uniqueChatters,
        modCount: b.modCount,
        viewerCount,
        chatterRate,
      };
    });

  const topChatters = [...userCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([user, count]) => ({ user, count }));

  const topEmotes = [...emoteCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const anomalies = detectEngagementAnomalies(buckets, { markers });

  return {
    totalMessages,
    uniqueUsers: userCounts.size,
    totalModEvents,
    peakViewers,
    buckets,
    markers,
    topChatters,
    topEmotes,
    anomalies,
  };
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
  if (!out.moderation && entry.type && ["delete", "timeout", "ban", "unban", "raid", "room_mode"].includes(entry.type)) {
    out.kind = "event";
    out.moderation = {
      type: entry.type,
      mod: entry.mod ?? entry.moderator ?? null,
      duration: entry.duration ?? null,
      expiresAt: entry.expiresAt ?? null,
      viewers: entry.viewers ?? null,
      message: entry.message ?? null,
      subMode: entry.subMode ?? null,
      emoteMode: entry.emoteMode ?? null,
      slowMode: entry.slowMode ?? null,
      slowInterval: entry.slowInterval ?? null,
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
