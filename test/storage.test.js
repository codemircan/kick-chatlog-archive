import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs = [];

async function makeTempBase() {
  const dir = await mkdtemp(join(tmpdir(), "chatlog-storage-"));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

const MSG = {
  channel: "paymoneywubby",
  user: "flovaar",
  message: "i feel a tension",
  timestamp: "2026-12-02T16:55:33.000Z",
  reply: null,
};

describe("buildLogDir", () => {
  test("chatlogs/username/year/month/day yolunu üretir", async () => {
    const { buildLogDir } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    const dir = buildLogDir("paymoneywubby", "2026-12-02T16:55:33.000Z", base);

    assert.equal(dir, join(base, "paymoneywubby", "2026", "12", "02"));
  });

  test("ay ve gün iki haneli (sıfır dolgulu) olur", async () => {
    const { buildLogDir } = await import("../src/storage/writer.js");

    const dir = buildLogDir("xqc", "2026-01-05T00:00:00.000Z", "/base");
    assert.equal(dir, join("/base", "xqc", "2026", "01", "05"));
  });

  test("UTC tarih kullanılır (offset'li timestamp)", async () => {
    const { buildLogDir } = await import("../src/storage/writer.js");

    // 2026-01-01T01:00+02:00 → UTC'de 2025-12-31
    const dir = buildLogDir("xqc", "2026-01-01T01:00:00+02:00", "/base");
    assert.equal(dir, join("/base", "xqc", "2025", "12", "31"));
  });

  test("path traversal içeren kanal adını reddeder", async () => {
    const { buildLogDir } = await import("../src/storage/writer.js");

    assert.throws(() => buildLogDir("../evil", "2026-12-02T00:00:00Z", "/base"), /Geçersiz kanal adı/);
    assert.throws(() => buildLogDir("..", "2026-12-02T00:00:00Z", "/base"), /Geçersiz kanal adı/);
    assert.throws(() => buildLogDir("a/b", "2026-12-02T00:00:00Z", "/base"), /Geçersiz kanal adı/);
    assert.throws(() => buildLogDir("", "2026-12-02T00:00:00Z", "/base"), /channel bir string/);
  });

  test("geçersiz timestamp reddedilir", async () => {
    const { buildLogDir } = await import("../src/storage/writer.js");

    assert.throws(() => buildLogDir("xqc", "not-a-date", "/base"), /Geçersiz timestamp/);
    assert.throws(() => buildLogDir("xqc", undefined, "/base"), /Geçersiz timestamp/);
  });
});

describe("appendMessages", () => {
  test("örnek veri → doğru yolda dosyalar oluşur, içerik doğru", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    const result = await appendMessages([MSG], { baseDir: base });

    assert.equal(result.total, 1);
    assert.equal(result.files.length, 1);

    const dir = join(base, "paymoneywubby", "2026", "12", "02");

    // saatlik NDJSON (16.jsonl)
    const jsonlRaw = await readFile(join(dir, "16.jsonl"), "utf-8");
    const lines = jsonlRaw.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0], ["16:55:33", "flovaar", "i feel a tension"]);

    // varsayılan olarak messages.md yazılmaz
    await assert.rejects(stat(join(dir, "messages.md")), { code: "ENOENT" });

    // writeMarkdown: true ile messages.md yazılır
    await appendMessages([MSG], { baseDir: base, writeMarkdown: true });
    const mdRaw = await readFile(join(dir, "messages.md"), "utf-8");
    assert.ok(mdRaw.startsWith("# paymoneywubby — 2026-12-02"));
    assert.ok(mdRaw.includes("`16:55:33` **flovaar**: i feel a tension"));
  });

  test("klasörler recursive oluşturulur", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendMessages([MSG], { baseDir: base });

    const info = await stat(join(base, "paymoneywubby", "2026", "12", "02"));
    assert.ok(info.isDirectory());
  });

  test("append: ikinci çağrı JSON dizisine ekler", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendMessages([MSG], { baseDir: base });
    const second = { ...MSG, user: "second", message: "hello" };
    const result = await appendMessages([second], { baseDir: base });

    assert.equal(result.total, 1);

    const jsonlRaw = await readFile(join(base, "paymoneywubby", "2026", "12", "02", "16.jsonl"), "utf-8");
    const parsed = jsonlRaw.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0][1], "flovaar");
    assert.equal(parsed[1][1], "second");
  });

  test("append: markdown'e satır ekler, başlık tekrarlanmaz", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendMessages([MSG], { baseDir: base, writeMarkdown: true });
    await appendMessages([{ ...MSG, user: "second", message: "hello" }], { baseDir: base, writeMarkdown: true });

    const mdRaw = await readFile(join(base, "paymoneywubby", "2026", "12", "02", "messages.md"), "utf-8");
    const headers = mdRaw.split("\n").filter((l) => l.startsWith("# "));
    assert.equal(headers.length, 1);
    assert.ok(mdRaw.includes("**flovaar**: i feel a tension"));
    assert.ok(mdRaw.includes("**second**: hello"));
  });

  test("farklı kanallar ve günler ayrı dosyalara yazılır", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    const result = await appendMessages(
      [
        MSG,
        { ...MSG, channel: "xqc" },
        { ...MSG, timestamp: "2026-12-03T10:00:00.000Z" },
      ],
      { baseDir: base }
    );

    assert.equal(result.total, 3);
    assert.equal(result.files.length, 3);

    const day1 = (
      await readFile(join(base, "paymoneywubby", "2026", "12", "02", "16.jsonl"), "utf-8")
    ).trim().split("\n");
    const day2 = (
      await readFile(join(base, "paymoneywubby", "2026", "12", "03", "10.jsonl"), "utf-8")
    ).trim().split("\n");
    const xqc = (
      await readFile(join(base, "xqc", "2026", "12", "02", "16.jsonl"), "utf-8")
    ).trim().split("\n");

    assert.equal(day1.length, 1);
    assert.equal(day2.length, 1);
    assert.equal(xqc.length, 1);
  });

  test("reply varsa markdown'da gösterilir", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendMessages([{ ...MSG, reply: "önceki mesaj" }], { baseDir: base, writeMarkdown: true });

    const mdRaw = await readFile(join(base, "paymoneywubby", "2026", "12", "02", "messages.md"), "utf-8");
    assert.ok(mdRaw.includes("(yanıt: önceki mesaj)"));

    const jsonlRaw = await readFile(join(base, "paymoneywubby", "2026", "12", "02", "16.jsonl"), "utf-8");
    const jsonParsed = JSON.parse(jsonlRaw.trim());
    assert.deepEqual(jsonParsed, ["16:55:33", "flovaar", "i feel a tension", "önceki mesaj"]);
  });

  test("boş array → dosya oluşturmaz, hata fırlatmaz", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    const result = await appendMessages([], { baseDir: base });

    assert.equal(result.total, 0);
    assert.equal(result.files.length, 0);
  });

  test("geçersiz input hata fırlatır", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await assert.rejects(() => appendMessages("not-an-array", { baseDir: base }), /messages bir array/);
    await assert.rejects(() => appendMessages([null], { baseDir: base }), /Mesaj #0 bir obje olmalı/);
    await assert.rejects(
      () => appendMessages([{ ...MSG, channel: "../evil" }], { baseDir: base }),
      /Geçersiz kanal adı/
    );
    await assert.rejects(
      () => appendMessages([{ ...MSG, timestamp: "bad" }], { baseDir: base }),
      /geçerli timestamp/
    );
    await assert.rejects(
      () => appendMessages([{ ...MSG, user: "" }], { baseDir: base }),
      /geçerli user/
    );
  });

  test("geçersiz timestamp'li mesaj diske yazılmaz (atomik gruplama)", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    // validation tüm mesajlarda toplu yapılır → hiçi yazılmaz
    await assert.rejects(
      () => appendMessages([MSG, { ...MSG, timestamp: "bad" }], { baseDir: base }),
      /geçerli timestamp/
    );

    await assert.rejects(
      stat(join(base, "paymoneywubby", "2026", "12", "02")),
      { code: "ENOENT" }
    );
  });
});

describe("appendMessages dayanıklılık (inceleme C1)", () => {
  const silent = { log() {}, error() {} };

  test("bozuk moderation.json karantinaya alınır, append sıfırdan devam eder", async () => {
    const { appendModerationEvents } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    const dir = join(base, "paymoneywubby", "2026", "12", "02");
    await mkdir(dir, { recursive: true });
    const corrupt = '{"yarım json';
    await writeFile(join(dir, "moderation.json"), corrupt, "utf-8");

    const ev = { type: "ban", channel: "paymoneywubby", user: "troll", permanent: true, timestamp: "2026-12-02T16:55:33.000Z" };
    await appendModerationEvents([ev], { baseDir: base, logger: silent });

    const parsed = JSON.parse(await readFile(join(dir, "moderation.json"), "utf-8"));
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].user, "troll");

    const entries = await readdir(dir);
    const quarantine = entries.find((f) => f.startsWith("moderation.json.corrupt-"));
    assert.ok(quarantine, `karantina dosyası beklenirdi: ${entries.join(", ")}`);
    assert.equal(await readFile(join(dir, quarantine), "utf-8"), corrupt, "orijinal içerik korunmalı");
  });

  test("array olmayan moderation.json da karantinaya alınır", async () => {
    const { appendModerationEvents } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    const dir = join(base, "paymoneywubby", "2026", "12", "02");
    await mkdir(dir, { recursive: true });
    const corrupt = '{"array_degil": true}';
    await writeFile(join(dir, "moderation.json"), corrupt, "utf-8");

    const ev = { type: "ban", channel: "paymoneywubby", user: "troll", permanent: true, timestamp: "2026-12-02T16:55:33.000Z" };
    await appendModerationEvents([ev], { baseDir: base, logger: silent });

    const parsed = JSON.parse(await readFile(join(dir, "moderation.json"), "utf-8"));
    assert.equal(parsed.length, 1);
    const entries = await readdir(dir);
    assert.ok(
      entries.some((f) => f.startsWith("moderation.json.corrupt-")),
      `karantina beklenirdi: ${entries.join(", ")}`
    );
  });

  test("kısmi grup hatasında hata writtenMessages/pendingMessages taşır", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    // ikinci kanal yolunu dosya yap → mkdir başarısız olur
    await writeFile(join(base, "yolkanal"), "blocked", "utf-8");

    const m1 = MSG;
    const m2 = { ...MSG, channel: "yolkanal", user: "ikinci" };

    await assert.rejects(
      () => appendMessages([m1, m2], { baseDir: base, logger: silent }),
      (err) => {
        assert.ok(Array.isArray(err.pendingMessages), "pendingMessages zorunlu");
        assert.ok(Array.isArray(err.writtenMessages), "writtenMessages zorunlu");
        assert.deepEqual(
          err.pendingMessages.map((m) => m.channel),
          ["yolkanal"],
          "yalnızca yazılmayan mesajlar pending"
        );
        assert.deepEqual(
          err.writtenMessages.map((m) => m.channel),
          ["paymoneywubby"],
          "yazılan mesajlar written"
        );
        return true;
      }
    );

    const first = (
      await readFile(join(base, "paymoneywubby", "2026", "12", "02", "16.jsonl"), "utf-8")
    ).trim().split("\n");
    assert.equal(first.length, 1, "ilk grup gerçekten yazılmış olmalı");
  });

  test("başarılı yazımda geçici (tmp) dosya kalmaz", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    await appendMessages([MSG], { baseDir: base, logger: silent, writeMarkdown: true });

    const entries = await readdir(join(base, "paymoneywubby", "2026", "12", "02"));
    assert.deepEqual(entries.sort(), ["16.jsonl", "messages.md"]);
  });
});

describe("readMessages", () => {
  test("yazılan mesajları geri okur", async () => {
    const { appendMessages, readMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendMessages([MSG], { baseDir: base });
    const read = await readMessages("paymoneywubby", "2026-12-02T16:55:33.000Z", { baseDir: base });

    assert.equal(read.length, 1);
    assert.deepEqual(read[0], MSG);
  });

  test("dosya yoksa boş array döner", async () => {
    const { readMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    const read = await readMessages("nobody", "2026-12-02T00:00:00Z", { baseDir: base });
    assert.deepEqual(read, []);
  });
});

describe("moderasyon, id tekilleştirme, yıldız koruması ve indeks", () => {
  test("aynı id iki kez veya yıldızlı içerikle gelirse duplicate/üzerine yazma olmaz", async () => {
    const { appendMessages, readMessages, isStarredOnly } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    assert.equal(isStarredOnly("***"), true);
    assert.equal(isStarredOnly("merhaba"), false);

    const orig = { ...MSG, id: "msg-1", message: "orijinal metin" };
    await appendMessages([orig], { baseDir: base });
    await appendMessages([{ ...orig, message: "****" }, { ...orig, message: "tekrar" }], { baseDir: base });

    const read = await readMessages("paymoneywubby", "2026-12-02T16:55:33.000Z", { baseDir: base });
    assert.equal(read.length, 1);
    assert.equal(read[0].message, "orijinal metin");
    assert.equal(read[0].id, "msg-1");
  });

  test("markMessagesDeleted orijinal içeriği koruyarak deleted ve deletedAt ekler", async () => {
    const { appendMessages, markMessagesDeleted, readMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendMessages([{ ...MSG, id: "msg-del-1", message: "silinecek mesaj" }], { baseDir: base });
    const res = await markMessagesDeleted(
      [
        {
          channel: "paymoneywubby",
          dateStr: "2026-12-02",
          messageId: "msg-del-1",
          deletedAt: "2026-12-02T17:00:00.000Z",
          deletedBy: "mod1",
        },
      ],
      { baseDir: base }
    );

    assert.equal(res.updated, 1);
    const read = await readMessages("paymoneywubby", "2026-12-02T16:55:33.000Z", { baseDir: base });
    assert.equal(read.length, 1);
    assert.equal(read[0].message, "silinecek mesaj");
    assert.equal(read[0].deleted, true);
    assert.equal(read[0].deletedAt, "2026-12-02T17:00:00.000Z");
    assert.equal(read[0].deletedBy, "mod1");
  });

  test("appendModerationEvents moderation.json dosyasına yazar", async () => {
    const { appendModerationEvents } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendModerationEvents(
      [
        {
          type: "timeout",
          channel: "paymoneywubby",
          user: "troll",
          moderator: "mod1",
          permanent: false,
          duration: 600,
          durationUnit: "seconds",
          expiresAt: null,
          timestamp: "2026-12-02T17:05:00.000Z",
        },
      ],
      { baseDir: base }
    );

    const raw = await readFile(join(base, "paymoneywubby", "2026", "12", "02", "moderation.json"), "utf-8");
    const parsed = JSON.parse(raw);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].type, "timeout");
    assert.equal(parsed[0].user, "troll");
    assert.equal(parsed[0].duration, 600);
  });

  test("buildMessageIndex bugün ve dünün loglarından id indeksini kurar", async () => {
    const { appendMessages, buildMessageIndex } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    const now = new Date("2026-12-03T12:00:00.000Z");

    await appendMessages(
      [
        { ...MSG, id: "y-1", timestamp: "2026-12-02T16:00:00.000Z" },
        { ...MSG, id: "t-1", timestamp: "2026-12-03T10:00:00.000Z" },
        { ...MSG, id: "old-1", timestamp: "2026-12-01T10:00:00.000Z" },
      ],
      { baseDir: base }
    );

    const idx = await buildMessageIndex(base, { now });
    assert.equal(idx.has("y-1"), true);
    assert.equal(idx.has("t-1"), true);
    assert.equal(idx.has("old-1"), false, "2 günden eski dosya taranmaz");
  });

  test("appendViewerSamples ve readViewerSamples viewers.jsonl yazar ve okur", async () => {
    const { appendViewerSamples, readViewerSamples } = await import("../src/storage/writer.js");
    const base = await makeTempBase();

    await appendViewerSamples(
      [
        { channel: "eray", viewerCount: 1500, timestamp: "2026-12-06T16:10:00.000Z" },
        { channel: "eray", viewerCount: 4200, timestamp: "2026-12-06T16:15:00.000Z" },
      ],
      { baseDir: base }
    );

    const read = await readViewerSamples("eray", "2026-12-06T00:00:00Z", { baseDir: base });
    assert.equal(read.length, 2);
    assert.equal(read[0].viewerCount, 1500);
    assert.equal(read[1].viewerCount, 4200);
  });
});
