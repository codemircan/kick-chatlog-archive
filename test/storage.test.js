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

    // messages.json (kompakt tuple + minify)
    const jsonRaw = await readFile(join(dir, "messages.json"), "utf-8");
    const parsed = JSON.parse(jsonRaw);
    assert.equal(parsed.length, 1);
    assert.deepEqual(parsed[0], ["16:55:33", "flovaar", "i feel a tension"]);
    assert.ok(!jsonRaw.includes("\n  "), "pretty-print boşlukları olmamalı");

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

    const jsonRaw = await readFile(join(base, "paymoneywubby", "2026", "12", "02", "messages.json"), "utf-8");
    const parsed = JSON.parse(jsonRaw);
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

    const day1 = JSON.parse(
      await readFile(join(base, "paymoneywubby", "2026", "12", "02", "messages.json"), "utf-8")
    );
    const day2 = JSON.parse(
      await readFile(join(base, "paymoneywubby", "2026", "12", "03", "messages.json"), "utf-8")
    );
    const xqc = JSON.parse(await readFile(join(base, "xqc", "2026", "12", "02", "messages.json"), "utf-8"));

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

    const jsonParsed = JSON.parse(
      await readFile(join(base, "paymoneywubby", "2026", "12", "02", "messages.json"), "utf-8")
    );
    assert.deepEqual(jsonParsed[0], ["16:55:33", "flovaar", "i feel a tension", "önceki mesaj"]);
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

  test("bozuk messages.json karantinaya alınır, append sıfırdan devam eder", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    const dir = join(base, "paymoneywubby", "2026", "12", "02");
    await mkdir(dir, { recursive: true });
    const corrupt = '{"yarım json';
    await writeFile(join(dir, "messages.json"), corrupt, "utf-8");

    const result = await appendMessages([MSG], { baseDir: base, logger: silent });

    assert.equal(result.total, 1);
    const parsed = JSON.parse(await readFile(join(dir, "messages.json"), "utf-8"));
    assert.deepEqual(parsed, [["16:55:33", "flovaar", "i feel a tension"]], "append temiz array ile devam etmeli");

    const entries = await readdir(dir);
    const quarantine = entries.find((f) => f.startsWith("messages.json.corrupt-"));
    assert.ok(quarantine, `karantina dosyası beklenirdi: ${entries.join(", ")}`);
    assert.equal(await readFile(join(dir, quarantine), "utf-8"), corrupt, "orijinal içerik korunmalı");
  });

  test("array olmayan messages.json da karantinaya alınır", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    const dir = join(base, "paymoneywubby", "2026", "12", "02");
    await mkdir(dir, { recursive: true });
    const corrupt = '{"array_degil": true}';
    await writeFile(join(dir, "messages.json"), corrupt, "utf-8");

    await appendMessages([MSG], { baseDir: base, logger: silent });

    const parsed = JSON.parse(await readFile(join(dir, "messages.json"), "utf-8"));
    assert.deepEqual(parsed, [["16:55:33", "flovaar", "i feel a tension"]]);
    const entries = await readdir(dir);
    assert.ok(
      entries.some((f) => f.startsWith("messages.json.corrupt-")),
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

    const first = JSON.parse(
      await readFile(join(base, "paymoneywubby", "2026", "12", "02", "messages.json"), "utf-8")
    );
    assert.equal(first.length, 1, "ilk grup gerçekten yazılmış olmalı");
  });

  test("başarılı yazımda geçici (tmp) dosya kalmaz", async () => {
    const { appendMessages } = await import("../src/storage/writer.js");
    const base = await makeTempBase();
    await appendMessages([MSG], { baseDir: base, logger: silent, writeMarkdown: true });

    const entries = await readdir(join(base, "paymoneywubby", "2026", "12", "02"));
    assert.deepEqual(entries.sort(), ["messages.json", "messages.md"]);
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
