import { test, describe } from "node:test";
import assert from "node:assert/strict";

describe("collector normalizeMessage", () => {
  test("tam ham Kick mesajı doğru şemaya dönüşür", async () => {
    const { normalizeMessage } = await import("../src/collector/index.js");

    // Gerçek Kick ChatMessageEvent data alanı (canlı testten alınan yapı)
    const raw = {
      id: "91c5e2fa-159a-49bb-88c5-3907629bb7e4",
      chatroom_id: 55611130,
      content: "i feel a tension",
      type: "message",
      created_at: "2026-12-02T16:55:33+00:00",
      sender: { id: 1001611416, username: "flovaar", slug: "flovaar" },
      metadata: { message_ref: "1796230535601" },
    };

    const result = normalizeMessage("paymoneywubby", raw);

    assert.equal(result.channel, "paymoneywubby");
    assert.equal(result.user, "flovaar");
    assert.equal(result.message, "i feel a tension");
    assert.equal(result.reply, null);
    // +00:00 offset → ISO 8601 UTC
    assert.equal(result.timestamp, "2026-12-02T16:55:33.000Z");
  });

  test("timestamp ISO 8601 formatına çevrilir", async () => {
    const { toIso8601 } = await import("../src/collector/index.js");

    assert.equal(toIso8601("2026-12-02T16:55:33+00:00"), "2026-12-02T16:55:33.000Z");
    assert.equal(toIso8601("2026-12-02T16:55:33.123+00:00"), "2026-12-02T16:55:33.123Z");
    assert.equal(toIso8601("2026-12-02T18:55:33+02:00"), "2026-12-02T16:55:33.000Z");
    assert.equal(toIso8601("2026-12-02T16:55:33.000Z"), "2026-12-02T16:55:33.000Z");
  });

  test("eksik/geçersiz timestamp şu anki zamanı döner", async () => {
    const { toIso8601 } = await import("../src/collector/index.js");

    const before = Date.now();
    const result = toIso8601("not-a-date");
    const after = Date.now();

    assert.ok(!Number.isNaN(Date.parse(result)));
    const ts = Date.parse(result);
    assert.ok(ts >= before - 1000 && ts <= after + 1000);
    // undefined/null/boş string → şimdi'ye yakın geçerli zaman
    for (const v of [undefined, null, "", "not-a-date"]) {
      const t = Date.parse(toIso8601(v));
      assert.ok(t >= before - 1000 && t <= after + 1000, `geçersiz değer şimdi'ye yakın olmalı: ${v}`);
    }
  });

  test("reply objesi content ile alınır", async () => {
    const { normalizeMessage } = await import("../src/collector/index.js");

    const raw = {
      sender: { username: "user1" },
      content: "answer",
      created_at: "2026-12-02T14:30:00+00:00",
      reply: { content: "Previous message" },
    };

    const result = normalizeMessage("xqc", raw);
    assert.equal(result.reply, "Previous message");
  });

  test("reply string ise alınır, boşsa null döner", async () => {
    const { normalizeMessage } = await import("../src/collector/index.js");

    assert.equal(
      normalizeMessage("xqc", { content: "a", reply: "direct string" }).reply,
      "direct string"
    );
    assert.equal(normalizeMessage("xqc", { content: "a", reply: "" }).reply, null);
    assert.equal(normalizeMessage("xqc", { content: "a", reply: {} }).reply, null);
    assert.equal(normalizeMessage("xqc", { content: "a" }).reply, null);
  });

  test("eksik alanlar için varsayılan değerler", async () => {
    const { normalizeMessage } = await import("../src/collector/index.js");

    const result = normalizeMessage("xqc", {});

    assert.equal(result.channel, "xqc");
    assert.equal(result.user, "unknown");
    assert.equal(result.message, "");
    assert.ok(typeof result.timestamp === "string");
    assert.ok(!Number.isNaN(Date.parse(result.timestamp)));
    assert.equal(result.reply, null);
  });

  test("null/undefined data güvenli şekilde işlenir", async () => {
    const { normalizeMessage } = await import("../src/collector/index.js");

    const r1 = normalizeMessage("xqc", null);
    const r2 = normalizeMessage("xqc", undefined);

    for (const r of [r1, r2]) {
      assert.equal(r.user, "unknown");
      assert.equal(r.message, "");
      assert.equal(r.reply, null);
    }
  });

  test("content string değilse boş string döner", async () => {
    const { normalizeMessage } = await import("../src/collector/index.js");

    const result = normalizeMessage("xqc", { content: 12345, sender: { username: 99 } });
    assert.equal(result.message, "");
    assert.equal(result.user, "unknown"); // username string değilse fallback
  });
});

describe("createCollector", () => {
  test("collect normalize eder ve buffer'a ekler", async () => {
    const { createCollector } = await import("../src/collector/index.js");

    const collector = createCollector();
    assert.equal(collector.size, 0);

    const msg = collector.collect("xqc", {
      content: "hello",
      created_at: "2026-12-02T14:30:00+00:00",
      sender: { username: "alice" },
    });

    assert.equal(msg.user, "alice");
    assert.equal(collector.size, 1);
    assert.equal(collector.peek()[0].message, "hello");
  });

  test("drain tüm mesajları döndürür ve buffer'ı temizler", async () => {
    const { createCollector } = await import("../src/collector/index.js");

    const collector = createCollector();
    collector.collect("a", { content: "1", sender: { username: "u1" } });
    collector.collect("b", { content: "2", sender: { username: "u2" } });
    assert.equal(collector.size, 2);

    const drained = collector.drain();
    assert.equal(drained.length, 2);
    assert.equal(collector.size, 0);
    assert.deepEqual(
      drained.map((m) => m.message),
      ["1", "2"]
    );

    // ikinci drain boş döner
    assert.equal(collector.drain().length, 0);
  });

  test("peek buffer'ı değiştirmez", async () => {
    const { createCollector } = await import("../src/collector/index.js");

    const collector = createCollector();
    collector.collect("a", { content: "x", sender: { username: "u" } });

    const view = collector.peek();
    view.push({ injected: true });
    assert.equal(collector.size, 1);
  });
});
