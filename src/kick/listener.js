import { createClient } from "@retconned/kick-js";

/**
 * Kick chat dinleyicisi oluşturur.
 * Her streamer için read-only bir client bağlanır.
 *
 * @param {string[]} streamers - İzlenecek Kick kullanıcı adları
 * @param {(msg: KickMessage) => void} onMessage - Mesaj geldiğinde çağrılır
 * @param {object} [options]
 * @param {boolean} [options.logger] - kick-js loglarını aç
 * @returns {{ disconnect: () => void, clients: Map<string, object> }}
 */
export function createListener(streamers, onMessage, options = {}) {
  if (!Array.isArray(streamers) || streamers.length === 0) {
    throw new Error("streamers bir array ve boş olmamalı");
  }
  if (typeof onMessage !== "function") {
    throw new Error("onMessage bir function olmalı");
  }

  const clients = new Map();

  for (const username of streamers) {
    const client = createClient(username, {
      readOnly: true,
      plainEmote: true,
      logger: options.logger ?? false,
    });

    client.on("ready", () => {
      console.log(`✅ Bağlandı: ${username}`);
    });

    client.on("ChatMessage", (data) => {
      try {
        const msg = normalizeMessage(username, data);
        onMessage(msg);
      } catch (err) {
        console.error(`⚠️  Mesaj işleme hatası (${username}):`, err.message);
      }
    });

    client.on("error", (error) => {
      console.error(`❌ Hata (${username}):`, error?.message ?? error);
    });

    client.on("disconnect", () => {
      console.log(`🔌 Bağlantı koptu (${username}), yeniden bağlanıyor...`);
    });

    clients.set(username, client);
  }

  return {
    clients,
    disconnect() {
      for (const [username, client] of clients) {
        try {
          if (typeof client.disconnect === "function") {
            client.disconnect();
          } else if (typeof client.destroy === "function") {
            client.destroy();
          }
          console.log(`🔌 Kapatıldı: ${username}`);
        } catch (err) {
          console.error(`⚠️  Kapatma hatası (${username}):`, err.message);
        }
      }
      clients.clear();
    },
  };
}

/**
 * Ham Kick mesajını normalize eder
 *
 * @param {string} channel - Hangi kanaldan geldi
 * @param {object} data - kick-js ChatMessage verisi
 * @returns {KickMessage}
 */
export function normalizeMessage(channel, data) {
  return {
    channel,
    user: data?.sender?.username ?? "unknown",
    message: data?.content ?? "",
    timestamp: data?.created_at ?? new Date().toISOString(),
    reply: data?.reply?.content ?? null,
  };
}

/**
 * @typedef {object} KickMessage
 * @property {string} channel - Kanal adı (streamer)
 * @property {string} user - Mesajı yazan kullanıcı
 * @property {string} message - Mesaj içeriği
 * @property {string} timestamp - ISO 8601 zaman damgası
 * @property {string|null} reply - Yanıtlanan mesaj (varsa)
 */
