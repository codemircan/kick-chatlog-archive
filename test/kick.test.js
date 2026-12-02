import { test, describe } from "node:test";
import assert from "node:assert/strict";

describe("kick listener", () => {
  test("geçersiz streamers parametresi hata fırlatır", async () => {
    const { createListener } = await import("../src/kick/listener.js");

    assert.throws(() => createListener([], () => {}), /streamers bir array/);
    assert.throws(() => createListener(null, () => {}), /streamers bir array/);
    assert.throws(() => createListener("xqc", () => {}), /streamers bir array/);
  });

  test("geçersiz onMessage parametresi hata fırlatır", async () => {
    const { createListener } = await import("../src/kick/listener.js");

    assert.throws(() => createListener(["xqc"], null), /onMessage bir function/);
    assert.throws(() => createListener(["xqc"], "not-a-function"), /onMessage bir function/);
  });

  test("centrifuge bağımlılığı yüklenebilir", async () => {
    const centrifuge = await import("centrifuge");
    assert.equal(typeof centrifuge.Centrifuge, "function");
  });
});

describe("normalizeMessage", () => {
  test("tam veri ile doğru şema döner", async () => {
    const { normalizeMessage } = await import("../src/kick/listener.js");

    const raw = {
      sender: { username: "chatter123" },
      content: "Hello world!",
      created_at: "2026-12-02T14:30:00.000Z",
      reply: { content: "Previous message" },
    };

    const result = normalizeMessage("xqc", raw);

    assert.equal(result.channel, "xqc");
    assert.equal(result.user, "chatter123");
    assert.equal(result.message, "Hello world!");
    assert.equal(result.timestamp, "2026-12-02T14:30:00.000Z");
    assert.equal(result.reply, "Previous message");
  });

  test("reply yoksa null döner", async () => {
    const { normalizeMessage } = await import("../src/kick/listener.js");

    const raw = {
      sender: { username: "user1" },
      content: "No reply",
      created_at: "2026-12-02T14:30:00.000Z",
    };

    const result = normalizeMessage("xqc", raw);

    assert.equal(result.reply, null);
  });

  test("eksik alanlar için varsayılan değerler", async () => {
    const { normalizeMessage } = await import("../src/kick/listener.js");

    const result = normalizeMessage("xqc", {});

    assert.equal(result.channel, "xqc");
    assert.equal(result.user, "unknown");
    assert.equal(result.message, "");
    assert.ok(typeof result.timestamp === "string");
    assert.equal(result.reply, null);
  });

  test("reply objesi content alanı yoksa null döner", async () => {
    const { normalizeMessage } = await import("../src/kick/listener.js");

    const raw = {
      sender: { username: "user1" },
      content: "test",
      created_at: "2026-12-02T14:30:00.000Z",
      reply: {},
    };

    const result = normalizeMessage("xqc", raw);

    assert.equal(result.reply, null);
  });
});
