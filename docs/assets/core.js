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
 * Arşivdeki bir mesaj girdisini (kompakt tuple veya eski obje) standart
 * mesaj objesine çevirir.
 *
 * @param {Array|object} entry
 * @param {{channel?: string, date?: string}} [ctx]
 * @returns {{channel: string, user: string, message: string, timestamp: string, reply: string|null}}
 */
export function normalizeStoredMessage(entry, { channel, date } = {}) {
  if (Array.isArray(entry)) {
    const [time, user, message, reply] = entry;
    const timestamp =
      typeof time === "string" && /^\d{2}:\d{2}:\d{2}$/.test(time) && date
        ? `${date}T${time}.000Z`
        : String(time ?? "");
    return {
      channel: channel ?? "",
      user: String(user ?? "unknown"),
      message: String(message ?? ""),
      timestamp,
      reply: typeof reply === "string" && reply.length > 0 ? reply : null,
    };
  }
  return {
    ...entry,
    channel: entry.channel ?? channel ?? "",
    reply: entry.reply ?? null,
  };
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
export async function* searchAll(files, { query, channel, fetchJson, cache, signal, start = 0, onProgress }) {
  const filtered = channel == null ? files : files.filter((f) => f.channel === channel);
  const targets = filtered.slice(start); // channel süzgeci ÖNCE, start SONRA
  const total = filtered.length;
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
      return JSON.parse(text)
        .map((entry) => ({
          ...normalizeStoredMessage(entry, { channel: file.channel, date: file.date }),
          date: file.date,
        }))
        .filter((m) => matchesQuery(m, query));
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
