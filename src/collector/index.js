// Faz 4: Collector — ham Kick ChatMessageEvent verisini normalize eder
// ve bellekte toplar (Faz 5 storage bu buffer'dan beslenir).

/**
 * Değeri ISO 8601'e çevirir (UTC, 'Z' suffix).
 * Kick "2026-12-02T16:55:33+00:00" formatı gönderir → "2026-12-02T16:55:33.000Z".
 * Eksik/geçersiz değer → şu anki zaman.
 *
 * @param {unknown} value
 * @returns {string} ISO 8601 zaman damgası
 */
export function toIso8601(value) {
  if (value == null || value === "") {
    return new Date().toISOString();
  }
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}

/**
 * Yanıt (reply) içeriğini çıkarır.
 * Desteklenen biçimler: { content: "..." }, "metin", yok → null.
 *
 * @param {object} raw
 * @returns {string|null}
 */
function extractReply(raw) {
  const reply = raw?.reply;
  if (reply == null) return null;
  if (typeof reply === "string") return reply.length > 0 ? reply : null;
  if (typeof reply === "object" && typeof reply.content === "string" && reply.content.length > 0) {
    return reply.content;
  }
  return null;
}

/**
 * Ham Kick mesajını normalize eder.
 *
 * @param {string} channel - Kanal adı (streamer kullanıcı adı)
 * @param {object} data - Ham ChatMessageEvent verisi (data.data alanı)
 * @returns {KickMessage}
 */
export function normalizeMessage(channel, data) {
  const raw = data ?? {};
  const username = raw?.sender?.username;
  const content = raw?.content;
  const rawId = raw?.id;
  const msg = {
    channel,
    user: typeof username === "string" && username.length > 0 ? username : "unknown",
    message: typeof content === "string" ? content : "",
    timestamp: toIso8601(raw?.created_at),
    reply: extractReply(raw),
  };
  if (typeof rawId === "string" && rawId.length > 0) {
    msg.id = rawId;
  } else if (typeof rawId === "number") {
    msg.id = String(rawId);
  }
  return msg;
}

/**
 * Mesajları bellekte toplayan collector.
 * Her collect çağrısı normalize edilmiş mesajı buffer'a ekler.
 *
 * @returns {{ collect: (channel: string, data: object) => KickMessage,
 *            size: number,
 *            peek: () => KickMessage[],
 *            drain: () => KickMessage[] }}
 */
export function createCollector() {
  const messages = [];

  return {
    /** Ham mesajı normalize eder, buffer'a ekler, normalize edilmişini döner. */
    collect(channel, data) {
      const msg = normalizeMessage(channel, data);
      messages.push(msg);
      return msg;
    },
    /** Buffer'daki mesaj sayısı. */
    get size() {
      return messages.length;
    },
    /** Buffer'ı kopyasız gösterir (değiştirilemez varsayılır). */
    peek() {
      return [...messages];
    },
    /** Tüm mesajları döndürür ve buffer'ı temizler. */
    drain() {
      return messages.splice(0, messages.length);
    },
  };
}

/**
 * @typedef {object} KickMessage
 * @property {string} channel - Kanal adı (streamer)
 * @property {string} user - Mesajı yazan kullanıcı
 * @property {string} message - Mesaj içeriği
 * @property {string} timestamp - ISO 8601 zaman damgası (UTC, Z)
 * @property {string|null} reply - Yanıtlanan mesaj (varsa)
 */
