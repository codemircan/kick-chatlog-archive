// Faz 9: Mock WebSocket testi — gerçek ağ ve gerçek Centrifuge olmadan
// listener'ın bağlantı akışı ve publication işleme mantığını doğrular.
//
// İki katman mock'lanır:
//   1. global fetch  → Kick REST uçları (kanal bilgisi, JWT, WS URL)
//   2. centrifugeFactory → sahte Centrifuge/subscription (WS katmanı)

import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";

const CHAT_EVENT = "App\\Events\\ChatMessageEvent";
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

// ---- Mock: fetch --------------------------------------------------------

function makeFetchMock({ channelStatus = 200, channelBody } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes("/api/v2/channels/")) {
      if (channelStatus !== 200) {
        return { ok: false, status: channelStatus, json: async () => ({ message: "Not Found" }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => channelBody ?? { id: 123, chatroom: { id: 456 }, followers_count: 50000 },
      };
    }
    if (u.includes("/realtime/auth/connection")) {
      return { ok: true, status: 200, json: async () => ({ data: { token: "jwt-test" } }) };
    }
    if (u.includes("/chat/connection")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { connections: [{ credentials: { url: "wss://realtime.test/connection/websocket" } }] },
        }),
      };
    }
    throw new Error(`Beklenmeyen fetch: ${u}`);
  };
  return { calls, impl };
}

// ---- Mock: Centrifuge (WebSocket istemcisi) ------------------------------

class FakeSub {
  constructor(channel) {
    this.channel = channel;
    this.handlers = {};
    this.subscribeCalls = 0;
  }
  on(evt, fn) {
    (this.handlers[evt] ??= []).push(fn);
  }
  subscribe() {
    this.subscribeCalls++;
  }
  emit(evt, ctx) {
    for (const fn of this.handlers[evt] ?? []) fn(ctx);
  }
}

class FakeCentrifuge {
  constructor(url, opts) {
    this.url = url;
    this.opts = opts;
    this.handlers = {};
    this.subs = [];
    this.connectCalls = 0;
    this.disconnectCalls = 0;
  }
  on(evt, fn) {
    (this.handlers[evt] ??= []).push(fn);
  }
  newSubscription(channel) {
    const sub = new FakeSub(channel);
    this.subs.push(sub);
    return sub;
  }
  connect() {
    this.connectCalls++;
  }
  disconnect() {
    this.disconnectCalls++;
  }
  emit(evt, ctx) {
    for (const fn of this.handlers[evt] ?? []) fn(ctx);
  }
}

function makeCentrifugeFactory() {
  const instances = [];
  return {
    instances,
    factory: (url, opts) => {
      const c = new FakeCentrifuge(url, opts);
      instances.push(c);
      return c;
    },
  };
}

function captureConsole() {
  const logs = [];
  const errors = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => logs.push(a.map(String).join(" "));
  console.error = (...a) => errors.push(a.map(String).join(" "));
  return {
    logs,
    errors,
    restore() {
      console.log = origLog;
      console.error = origErr;
    },
  };
}

// ---- Testler -------------------------------------------------------------

describe("mock WebSocket: bağlantı akışı", () => {
  test("REST uçları sırayla çağrılır, WS URL ve JWT ile centrifuge kurulur", async () => {
    const fetchMock = makeFetchMock();
    globalThis.fetch = fetchMock.impl;
    const { factory, instances } = makeCentrifugeFactory();

    const { createListener } = await import("../src/kick/listener.js");
    const listener = createListener(["testchan"], () => {}, { centrifugeFactory: factory });

    const handle = await listener.clients.get("testchan");
    assert.ok(handle, "bağlantı başarılı olmalı");

    // fetch: kanal → JWT → chat connection
    assert.equal(fetchMock.calls.length, 3);
    assert.match(fetchMock.calls[0].url, /kick\.com\/api\/v2\/channels\/testchan$/);
    assert.match(fetchMock.calls[1].url, /realtime\/auth\/connection$/);
    assert.equal(fetchMock.calls[1].opts.method, "POST");
    assert.match(fetchMock.calls[2].url, /realtime\/channels\/123\/chat\/connection$/);

    // centrifuge: doğru URL + token
    assert.equal(instances.length, 1);
    const c = instances[0];
    assert.equal(c.url, "wss://realtime.test/connection/websocket");
    assert.equal(c.opts.token, "jwt-test");
    assert.equal(c.connectCalls, 1);

    // abone olunan kanal: chatrooms.{chatroomId}.v2
    assert.equal(c.subs.length, 1);
    assert.equal(c.subs[0].channel, "chatrooms.456.v2");
    assert.equal(c.subs[0].subscribeCalls, 1);

    // disconnect güvenli
    handle.disconnect();
    handle.disconnect(); // ikinci çağrı da fırlatmamalı
    assert.equal(c.disconnectCalls, 2);
    listener.disconnect();
  });

  test("getToken yenileme taze JWT alır", async () => {
    const fetchMock = makeFetchMock();
    globalThis.fetch = fetchMock.impl;
    const { factory, instances } = makeCentrifugeFactory();

    const { createListener } = await import("../src/kick/listener.js");
    const listener = createListener(["testchan"], () => {}, { centrifugeFactory: factory });
    await listener.clients.get("testchan");

    const authCalls = () => fetchMock.calls.filter((c) => c.url.includes("auth/connection")).length;
    assert.equal(authCalls(), 1, "ilk JWT bir kez alındı");

    const refreshed = await instances[0].opts.getToken();
    assert.equal(refreshed, "jwt-test");
    assert.equal(authCalls(), 2, "getToken ikinci JWT almalı");
    listener.disconnect();
  });

  test("kanal bilgisi404 → handle null, hata loglanır", async () => {
    const fetchMock = makeFetchMock({ channelStatus: 404 });
    globalThis.fetch = fetchMock.impl;
    const { factory, instances } = makeCentrifugeFactory();
    const cap = captureConsole();

    try {
      const { createListener } = await import("../src/kick/listener.js");
      const listener = createListener(["yokkanal"], () => {}, { centrifugeFactory: factory });
      const handle = await listener.clients.get("yokkanal");

      assert.equal(handle, null, "hatalı kanalda handle null olmalı");
      assert.equal(instances.length, 0, "centrifuge kurulmamalı");
      assert.ok(
        cap.errors.some((e) => e.includes("Bağlantı hatası") && e.includes("yokkanal")),
        `hata logu beklenirdi: ${JSON.stringify(cap.errors)}`
      );
      listener.disconnect(); // güvenli olmalı
    } finally {
      cap.restore();
    }
  });
});

describe("mock WebSocket: publication işleme", () => {
  async function connectedListener(onMessage) {
    const fetchMock = makeFetchMock();
    globalThis.fetch = fetchMock.impl;
    const { factory, instances } = makeCentrifugeFactory();
    const { createListener } = await import("../src/kick/listener.js");
    const listener = createListener(["testchan"], onMessage, { centrifugeFactory: factory, logger: true });
    const handle = await listener.clients.get("testchan");
    assert.ok(handle);
    return { listener, centrifuge: instances[0], sub: instances[0].subs[0] };
  }

  test("ChatMessageEvent → normalize edilmiş mesaj onMessage'a gider", async () => {
    const received = [];
    const { listener, sub } = await connectedListener((m) => received.push(m));

    sub.emit("publication", {
      data: {
        event: CHAT_EVENT,
        data: JSON.stringify({
          sender: { username: "alice" },
          content: "merhaba dünya",
          created_at: "2026-12-03T10:00:00+00:00",
          reply: { content: "önceki mesaj" },
        }),
      },
    });

    assert.equal(received.length, 1);
    assert.deepEqual(received[0], {
      channel: "testchan",
      user: "alice",
      message: "merhaba dünya",
      timestamp: "2026-12-03T10:00:00.000Z",
      reply: "önceki mesaj",
    });
    listener.disconnect();
  });

  test("data string değilse obje olarak işlenir", async () => {
    const received = [];
    const { listener, sub } = await connectedListener((m) => received.push(m));

    sub.emit("publication", {
      data: {
        event: CHAT_EVENT,
        data: { sender: { username: "bob" }, content: "obje data", created_at: "2026-12-03T11:00:00Z" },
      },
    });

    assert.equal(received.length, 1);
    assert.equal(received[0].user, "bob");
    assert.equal(received[0].message, "obje data");
    listener.disconnect();
  });

  test("diğer event türleri yoksayılır (UserBanned vs.)", async () => {
    const received = [];
    const { listener, sub } = await connectedListener((m) => received.push(m));

    for (const event of ["App\\Events\\UserBannedEvent", "App\\Events\\GiftEvent", "something.else"]) {
      sub.emit("publication", {
        data: { event, data: JSON.stringify({ sender: { username: "x" }, content: "y" }) },
      });
    }
    assert.equal(received.length, 0, "chat dışı event'ler onMessage'a ulaşmamalı");
    listener.disconnect();
  });

  test("bozuk JSON publication uygulamayı çökmez, hata loglanır", async () => {
    const received = [];
    const cap = captureConsole();
    try {
      const { listener, sub } = await connectedListener((m) => received.push(m));

      sub.emit("publication", { data: { event: CHAT_EVENT, data: "{bozuk json" } });
      sub.emit("publication", { data: null });
      sub.emit("publication", undefined);

      assert.equal(received.length, 0, "mesaj üretilmemeli");
      assert.ok(cap.errors.some((e) => e.includes("Mesaj işleme hatası")), `hata logu: ${JSON.stringify(cap.errors)}`);
      listener.disconnect();
    } finally {
      cap.restore();
    }
  });

  test("subscribed/disconnected/error olayları loglanır", async () => {
    const cap = captureConsole();
    try {
      const { listener, centrifuge, sub } = await connectedListener(() => {});
      sub.emit("subscribed", {});
      centrifuge.emit("disconnected", { reason: "test-kesinti" });
      centrifuge.emit("error", new Error("ws test hatası"));

      assert.ok(cap.logs.some((l) => l.includes("Abone olundu: testchan")), JSON.stringify(cap.logs));
      assert.ok(cap.logs.some((l) => l.includes("Bağlantı koptu") && l.includes("test-kesinti")), JSON.stringify(cap.logs));
      assert.ok(cap.errors.some((e) => e.includes("ws test hatası")), JSON.stringify(cap.errors));
      listener.disconnect();
    } finally {
      cap.restore();
    }
  });

  test("birden çok streamer bağımsız bağlantı kurar", async () => {
    const fetchMock = makeFetchMock();
    globalThis.fetch = fetchMock.impl;
    const { factory, instances } = makeCentrifugeFactory();
    const received = [];

    const { createListener } = await import("../src/kick/listener.js");
    const listener = createListener(
      ["kanal-a", "kanal-b"],
      (m) => received.push(m),
      { centrifugeFactory: factory }
    );

    const [ha, hb] = await Promise.all([listener.clients.get("kanal-a"), listener.clients.get("kanal-b")]);
    assert.ok(ha && hb, "ikisi de bağlanmalı");
    assert.equal(instances.length, 2, "kanal başına ayrı centrifuge");

    instances[0].subs[0].emit("publication", {
      data: { event: CHAT_EVENT, data: JSON.stringify({ sender: { username: "u" }, content: "a" }) },
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].channel, "kanal-a", "mesaj doğru kanalla etiketlenmeli");

    listener.disconnect();
    assert.equal(instances.every((c) => c.disconnectCalls >= 1), true, "hepsi kapatılmalı");
  });
});

describe("mock WebSocket: yeniden deneme ve kapanış (inceleme I3/I7)", () => {
  const channelCallsOf = (fetchMock) =>
    fetchMock.calls.filter((c) => c.url.includes("/api/v2/channels/")).length;

  test("geçici hata (503) yeniden denenir ve bağlantı kurulur", async () => {
    const base = makeFetchMock();
    let channelCalls = 0;
    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes("/api/v2/channels/")) {
        channelCalls++;
        if (channelCalls === 1) {
          return { ok: false, status: 503, json: async () => ({ message: "unavailable" }) };
        }
      }
      return base.impl(url, opts);
    };
    const { factory, instances } = makeCentrifugeFactory();
    const cap = captureConsole();

    try {
      const { createListener } = await import("../src/kick/listener.js");
      const listener = createListener(["testchan"], () => {}, {
        centrifugeFactory: factory,
        retryDelayMs: 1,
      });
      const handle = await listener.clients.get("testchan");

      assert.ok(handle, "yeniden deneme sonrası bağlanmalı");
      assert.equal(channelCalls, 2, "1 başarısız + 1 başarılı deneme");
      assert.equal(instances.length, 1, "tek bağlantı kurulur");
      assert.ok(
        cap.errors.some((e) => e.includes("yeniden denenecek") && e.includes("testchan")),
        `yeniden deneme logu beklenirdi: ${JSON.stringify(cap.errors)}`
      );
      listener.disconnect();
    } finally {
      cap.restore();
    }
  });

  test("404 yeniden denenmez (kalıcı hata, tek deneme)", async () => {
    const fetchMock = makeFetchMock({ channelStatus: 404 });
    globalThis.fetch = fetchMock.impl;
    const { factory } = makeCentrifugeFactory();
    const cap = captureConsole();

    try {
      const { createListener } = await import("../src/kick/listener.js");
      const listener = createListener(["yokkanal"], () => {}, {
        centrifugeFactory: factory,
        retryDelayMs: 1,
      });
      const handle = await listener.clients.get("yokkanal");

      assert.equal(handle, null);
      assert.equal(channelCallsOf(fetchMock), 1, "404 tek denemede kalmalı");
      listener.disconnect();
    } finally {
      cap.restore();
    }
  });

  test("maks deneme sınırında handle null döner", async () => {
    const fetchMock = makeFetchMock({ channelStatus: 503 });
    globalThis.fetch = fetchMock.impl;
    const { factory, instances } = makeCentrifugeFactory();
    const cap = captureConsole();

    try {
      const { createListener } = await import("../src/kick/listener.js");
      const listener = createListener(["duskanal"], () => {}, {
        centrifugeFactory: factory,
        retryDelayMs: 1,
        maxConnectRetries: 2,
      });
      const handle = await listener.clients.get("duskanal");

      assert.equal(handle, null, "sınır dolunca handle null");
      assert.equal(channelCallsOf(fetchMock), 3, "1 + 2 yeniden deneme");
      assert.equal(instances.length, 0, "bağlantı hiç kurulmamalı");
      listener.disconnect();
    } finally {
      cap.restore();
    }
  });

  test("connect sürerken disconnect → kurulan WS anında kapatılır (sızıntı yok)", async () => {
    let releaseChannel;
    const gate = new Promise((r) => (releaseChannel = r));
    const base = makeFetchMock();
    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes("/api/v2/channels/")) await gate;
      return base.impl(url, opts);
    };
    const { factory, instances } = makeCentrifugeFactory();

    const { createListener } = await import("../src/kick/listener.js");
    const listener = createListener(["testchan"], () => {}, {
      centrifugeFactory: factory,
      retryDelayMs: 1,
    });

    listener.disconnect(); // bağlantı hâlâ kuruluyor
    releaseChannel();
    const handle = await listener.clients.get("testchan");

    assert.equal(handle, null, "durdurulmuş dinleyiciye handle verilmez");
    assert.equal(instances.length, 1, "bağlantı kurulmuş olabilir ama...");
    assert.equal(instances[0].disconnectCalls, 1, "...anında kapatılmalı (WS sızıntısı yok)");
  });

  test("retry sırasında disconnect → denemeler durur, hata loglanmaz", async () => {
    const fetchMock = makeFetchMock({ channelStatus: 503 });
    globalThis.fetch = fetchMock.impl;
    const { factory } = makeCentrifugeFactory();
    const cap = captureConsole();

    try {
      const { createListener } = await import("../src/kick/listener.js");
      const listener = createListener(["testchan"], () => {}, {
        centrifugeFactory: factory,
        retryDelayMs: 50,
        maxConnectRetries: 100,
      });

      await new Promise((r) => setTimeout(r, 10)); // ilk deneme başarısız, bekliyor
      listener.disconnect();
      const handle = await listener.clients.get("testchan");

      assert.equal(handle, null);
      // denemeler kesilmiş olmalı: uzun bekleme tamamlanmadan promise çözülmeli
      assert.equal(fetchMock.calls.filter((c) => c.url.includes("/channels/")).length <= 2, true);
      assert.ok(!cap.errors.some((e) => e.includes("Bağlantı hatası")), "durdurma hata gibi loglanmamalı");
    } finally {
      cap.restore();
    }
  });
});
