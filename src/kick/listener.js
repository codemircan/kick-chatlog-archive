import { Centrifuge } from "centrifuge";
import { normalizeMessage, toIso8601 } from "../collector/index.js";

// Normalizasyon tek kaynaktan: src/collector/index.js
export { normalizeMessage };

// Kick realtime protokolü (Centrifugo tabanlı):
// 1. kick.com/api/v2/channels/{slug}  → kanal + chatroom bilgisi
// 2. web.kick.com/api/v1/realtime/auth/connection → JWT
// 3. web.kick.com/api/v1/realtime/channels/{id}/chat/connection → WS URL
// 4. WS'e bağlan, chatrooms.{chatroomId}.v2 kanalına abone ol

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";

const CHAT_MESSAGE_EVENT = "App\\Events\\ChatMessageEvent";
const MESSAGE_DELETED_EVENT = "App\\Events\\MessageDeletedEvent";
const USER_BANNED_EVENT = "App\\Events\\UserBannedEvent";
const USER_UNBANNED_EVENT = "App\\Events\\UserUnbannedEvent";
const STREAM_HOST_EVENT = "App\\Events\\StreamHostEvent";
const CHATROOM_UPDATED_EVENT = "App\\Events\\ChatroomUpdatedEvent";

/**
 * Kick moderasyon event'ini normalize eder (silme / ban / timeout / unban).
 * Desteklenmeyen event ise null döner.
 *
 * @param {string} channel
 * @param {string} eventName
 * @param {object} rawData
 * @returns {object|null}
 */
export function normalizeModerationEvent(channel, eventName, rawData) {
  const data = rawData ?? {};
  if (eventName === MESSAGE_DELETED_EVENT) {
    const rawId = data?.message?.id ?? data?.id;
    const messageId = typeof rawId === "string" ? rawId : typeof rawId === "number" ? String(rawId) : "";
    if (!messageId) return null;
    const deletedBy = data?.deleted_by?.username ?? data?.moderator?.username ?? null;
    return {
      type: "delete",
      channel,
      messageId,
      deletedAt: toIso8601(data?.created_at ?? data?.deleted_at),
      deletedBy: typeof deletedBy === "string" && deletedBy.length > 0 ? deletedBy : null,
    };
  }
  if (eventName === USER_BANNED_EVENT) {
    const permanent = Boolean(data?.permanent);
    const username = data?.user?.username;
    const mod = data?.banned_by?.username;
    return {
      type: permanent ? "ban" : "timeout",
      channel,
      user: typeof username === "string" && username.length > 0 ? username : "unknown",
      moderator: typeof mod === "string" && mod.length > 0 ? mod : null,
      permanent,
      duration: data?.duration ?? null,
      durationUnit: data?.duration_unit ?? null,
      expiresAt: data?.expires_at ? toIso8601(data.expires_at) : null,
      timestamp: toIso8601(data?.created_at),
    };
  }
  if (eventName === USER_UNBANNED_EVENT) {
    const username = data?.user?.username;
    const mod = data?.unbanned_by?.username ?? data?.banned_by?.username;
    return {
      type: "unban",
      channel,
      user: typeof username === "string" && username.length > 0 ? username : "unknown",
      moderator: typeof mod === "string" && mod.length > 0 ? mod : null,
      permanent: false,
      duration: null,
      durationUnit: null,
      expiresAt: null,
      timestamp: toIso8601(data?.created_at),
    };
  }
  if (eventName === STREAM_HOST_EVENT) {
    const hostUser = data?.host_username ?? data?.user?.username ?? "unknown";
    const viewers = Number(data?.number_viewers ?? 0);
    return {
      type: "raid",
      channel,
      user: typeof hostUser === "string" && hostUser.length > 0 ? hostUser : "unknown",
      viewers: Number.isFinite(viewers) ? viewers : 0,
      message: typeof data?.optional_message === "string" && data.optional_message.length > 0 ? data.optional_message : null,
      timestamp: toIso8601(data?.created_at),
    };
  }
  if (eventName === CHATROOM_UPDATED_EVENT) {
    const subMode = data?.subscribers_mode?.enabled;
    const emoteMode = data?.emotes_mode?.enabled ?? data?.emote_mode?.enabled;
    const slowMode = data?.slow_mode?.enabled;
    const slowInterval = data?.slow_mode?.message_interval ?? null;
    if (subMode === undefined && emoteMode === undefined && slowMode === undefined) {
      return null;
    }
    return {
      type: "room_mode",
      channel,
      subMode: subMode === undefined ? null : Boolean(subMode),
      emoteMode: emoteMode === undefined ? null : Boolean(emoteMode),
      slowMode: slowMode === undefined ? null : Boolean(slowMode),
      slowInterval: typeof slowInterval === "number" ? slowInterval : null,
      timestamp: toIso8601(data?.created_at),
    };
  }
  return null;
}

/**
 * Kanal bilgisini çeker (id, chatroom.id, followers_count, livestream).
 * @param {string} username
 * @returns {Promise<object>} hata durumunda `err.status` atanır (yeniden deneme kararı için)
 */
export async function fetchChannelInfo(username) {
  const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(username)}`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    const err = new Error(`Kanal bilgisi alınamadı (${username}): HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Realtime bağlantısı için JWT token alır.
 * @param {string} clientId
 * @returns {Promise<string>}
 */
export async function fetchConnectionToken(clientId) {
  const res = await fetch("https://web.kick.com/api/v1/realtime/auth/connection", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": BROWSER_UA,
      origin: "https://kick.com",
      referer: "https://kick.com/",
      "x-app-platform": "web",
    },
    body: JSON.stringify({ client_id: clientId }),
  });
  if (!res.ok) {
    const err = new Error(`Realtime token alınamadı: HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const token = json?.data?.token;
  if (!token) {
    throw new Error("Realtime token yanıtı boş");
  }
  return token;
}

/**
 * Kanal için realtime WebSocket URL'sini alır.
 * @param {number} channelId
 * @param {string} clientId
 * @returns {Promise<string>}
 */
export async function fetchChatConnection(channelId, clientId) {
  const res = await fetch(`https://web.kick.com/api/v1/realtime/channels/${channelId}/chat/connection`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": BROWSER_UA,
      origin: "https://kick.com",
      referer: "https://kick.com/",
      "x-app-platform": "web",
    },
    body: JSON.stringify({
      client: { id: clientId, type: "web" },
      capabilities: { accepted_providers: [{ provider: "pusher" }, { provider: "centrifugo" }] },
    }),
  });
  if (!res.ok) {
    const err = new Error(`Chat connection alınamadı (channel ${channelId}): HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const url = json?.data?.connections?.[0]?.credentials?.url;
  if (!url) {
    throw new Error("Chat connection yanıtında WS URL yok");
  }
  return url;
}

/**
 * Tek bir streamer kanalına bağlanır.
 * @param {string} username
 * @param {(msg: KickMessage) => void} onMessage
 * @param {object} [options]
 * @param {boolean} [options.logger]
 * @param {Function} [options.centrifugeFactory] - test için mock (ws, opts) => {on,newSubscription,connect,disconnect}
 * @returns {Promise<{ disconnect: () => void }>}
 */
async function connectStreamer(username, onMessage, options = {}) {
  const log = options.logger ? console.log : () => {};

  const info = await fetchChannelInfo(username);
  const channelId = info?.id;
  const chatroomId = info?.chatroom?.id;
  if (!channelId || !chatroomId) {
    throw new Error(`Kanal/sohbet odası id'si bulunamadı (${username})`);
  }

  const clientId = crypto.randomUUID();
  const token = await fetchConnectionToken(clientId);
  const wsUrl = await fetchChatConnection(channelId, clientId);

  const makeCentrifuge =
    options.centrifugeFactory ?? ((url, opts) => new Centrifuge(url, opts));
  const centrifuge = makeCentrifuge(wsUrl, {
    token,
    // Yeniden bağlanırken taze JWT al (token ~45 dk geçerli)
    getToken: () => fetchConnectionToken(clientId),
  });

  const channelName = `chatrooms.${chatroomId}.v2`;

  centrifuge.on("connected", () => {
    log(`✅ Bağlandı: ${username} (${channelName})`);
  });
  centrifuge.on("disconnected", (ctx) => {
    console.log(`🔌 Bağlantı koptu (${username}): ${ctx?.reason ?? "bilinmiyor"}, yeniden bağlanıyor...`);
  });
  centrifuge.on("error", (err) => {
    console.error(`❌ Hata (${username}):`, err?.message ?? JSON.stringify(err));
  });

  const sub = centrifuge.newSubscription(channelName);
  sub.on("subscribed", () => {
    log(`📥 Abone olundu: ${username}`);
  });
  sub.on("unsubscribed", (ctx) => {
    console.error(`⚠️  Abonelik kaldırıldı (${username}):`, JSON.stringify(ctx));
  });
  sub.on("publication", (ctx) => {
    try {
      const payload = ctx?.data;
      const eventName = payload?.event;
      if (!eventName) return;
      const rawData = typeof payload.data === "string" ? JSON.parse(payload.data) : payload.data;
      if (eventName === CHAT_MESSAGE_EVENT) {
        const msg = normalizeMessage(username, rawData);
        onMessage(msg);
        return;
      }
      const modEvent = normalizeModerationEvent(username, eventName, rawData);
      if (modEvent) {
        options.onModeration?.(modEvent);
      }
    } catch (err) {
      console.error(`⚠️  Mesaj işleme hatası (${username}):`, err.message);
    }
  });

  centrifuge.connect();
  sub.subscribe();

  return {
    disconnect() {
      try {
        centrifuge.disconnect();
      } catch {
        // zaten kapalı olabilir
      }
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Durdurma nedeniyle fırlatılan işaretli hata (loglanmaz). */
function cancelledError() {
  const err = new Error("dinleyici durduruldu");
  err.cancelled = true;
  return err;
}

/**
 * Hata geçici mi, yeniden denensin mi? (I3)
 * Ağ/bilinmeyen hatalar, 5xx, 429 ve 408 yeniden denenir;
 * 404 (kanal yok) ve diğer 4xx kalıcıdır, denenmez.
 *
 * @param {Error & {status?: number}} err
 * @returns {boolean}
 */
function isRetryableError(err) {
  const status = err?.status;
  if (typeof status !== "number") return true; // ağ hatası / bilinmeyen
  if (status === 408 || status === 429) return true;
  return status >= 500;
}

/**
 * Bağlantıyı üstel backoff ile yeniden dener (I3).
 * Varsayılan: 5 yeniden deneme, 1 sn taban, 30 sn tavan.
 *
 * @param {string} username
 * @param {(msg: KickMessage) => void} onMessage
 * @param {object} options
 * @param {() => boolean} isStopped - dinleyici durdurulduysa true
 * @returns {Promise<{disconnect: () => void}>}
 */
async function connectWithRetry(username, onMessage, options, isStopped) {
  const maxRetries = options.maxConnectRetries ?? 5;
  const baseDelayMs = options.retryDelayMs ?? 1000;
  let attempt = 0;
  for (;;) {
    if (isStopped()) throw cancelledError();
    try {
      return await connectStreamer(username, onMessage, options);
    } catch (err) {
      attempt++;
      if (isStopped()) throw cancelledError();
      if (attempt > maxRetries || !isRetryableError(err)) throw err;
      const delayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), 30_000);
      console.error(
        `⚠️ Bağlantı yeniden denenecek (${username}) ${attempt}/${maxRetries}, ${delayMs}ms sonra: ${err.message}`
      );
      await sleep(delayMs);
    }
  }
}

/**
 * Kick chat dinleyicisi oluşturur.
 * Her streamer için ayrı bir realtime bağlantısı kurar.
 *
 * Bağlantılar asenkron kurulur; geçici hatalar üstel backoff ile yeniden
 * denenir (kalıcı 4xx denenmez), hatalar konsola yazılır.
 * disconnect() sonrası kurulan bağlantılar anında kapatılır (WS sızıntısı yok).
 *
 * @param {string[]} streamers - İzlenecek Kick kullanıcı adları
 * @param {(msg: KickMessage) => void} onMessage - Mesaj geldiğinde çağrılır
 * @param {object} [options]
 * @param {boolean} [options.logger] - bağlantı loglarını aç
 * @param {Function} [options.centrifugeFactory] - test için mock WebSocket istemcisi
 * @param {number} [options.maxConnectRetries] - yeniden deneme hakkı (varsayılan 5)
 * @param {number} [options.retryDelayMs] - taban bekleme, ms (varsayılan 1000)
 * @returns {{ disconnect: () => void, clients: Map<string, Promise<object>> }}
 */
export function createListener(streamers, onMessage, options = {}) {
  if (!Array.isArray(streamers) || streamers.length === 0) {
    throw new Error("streamers bir array ve boş olmamalı");
  }
  if (typeof onMessage !== "function") {
    throw new Error("onMessage bir function olmalı");
  }

  const clients = new Map();
  const handles = [];
  let stopped = false;

  for (const username of streamers) {
    const promise = connectWithRetry(username, onMessage, options, () => stopped)
      .then((handle) => {
        if (stopped) {
          // connect sırasında duruldu → kurulan WS anında kapatılır (I7)
          try {
            handle.disconnect();
          } catch {
            // zaten kapalı olabilir
          }
          return null;
        }
        handles.push(handle);
        return handle;
      })
      .catch((err) => {
        if (err?.cancelled) return null; // normal durdurma, hata değil
        console.error(`❌ Bağlantı hatası (${username}):`, err.message);
        return null;
      });
    clients.set(username, promise);
  }

  return {
    clients,
    disconnect() {
      stopped = true;
      for (const handle of handles) {
        try {
          handle.disconnect();
          console.log(`🔌 Kapatıldı`);
        } catch (err) {
          console.error(`⚠️  Kapatma hatası:`, err.message);
        }
      }
      handles.length = 0;
    },
  };
}

/**
 * Periyodik olarak kanalların canlı izleyici sayısını (viewer_count) örnekler.
 * Ücretsiz Kick kanal API'sini kullanır; yayın kapalıysa örnek üretmez.
 *
 * @param {string[]} streamers
 * @param {(sample: {channel: string, viewerCount: number, timestamp: string}) => void} onSample
 * @param {object} [options]
 * @param {number} [options.intervalMs=180000] - örnekleme aralığı (varsayılan 3 dk)
 * @param {Function} [options.fetchInfo=fetchChannelInfo]
 * @returns {{ pollOnce: () => Promise<void>, stop: () => void }}
 */
export function createViewerSampler(streamers, onSample, options = {}) {
  const intervalMs = options.intervalMs ?? 180_000;
  const fetchInfo = options.fetchInfo ?? fetchChannelInfo;
  let stopped = false;

  async function pollOnce() {
    if (stopped) return;
    const ts = new Date().toISOString();
    await Promise.allSettled(
      streamers.map(async (username) => {
        if (stopped) return;
        const info = await fetchInfo(username);
        const count = info?.livestream?.viewer_count;
        if (info?.livestream && typeof count === "number" && Number.isFinite(count)) {
          onSample({ channel: username, viewerCount: count, timestamp: ts });
        }
      })
    );
  }

  const timer = setInterval(() => {
    pollOnce().catch(() => {});
  }, intervalMs);
  timer.unref?.();

  return {
    pollOnce,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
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
