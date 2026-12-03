import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Test ortamı için geçici dizin oluştur
let tmpDir;
let originalEnv;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "config-test-"));
  // Orijinal env'i sakla
  originalEnv = { ...process.env };
  // İlgili env alanlarını temizle
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_REPO_OWNER;
  delete process.env.GITHUB_REPO_NAME;
  delete process.env.PUSH_INTERVAL_MINUTES;
  delete process.env.MIN_FOLLOWERS;
});

afterEach(() => {
  // Env'i geri yükle
  process.env = originalEnv;
  // Geçici dizini temizle
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("config module", () => {
  test("eksik zorunlu alanlarla hata fırlatır", async () => {
    const { loadConfig } = await import("../src/config/index.js");
    assert.throws(
      () => loadConfig(),
      /Eksik yapılandırma alanları: GITHUB_TOKEN, GITHUB_REPO_OWNER, GITHUB_REPO_NAME/
    );
  });

  test("kısmi eksiklikte hangi alanların eksik olduğunu söyler", async () => {
    process.env.GITHUB_TOKEN = "test-token";
    const { loadConfig } = await import("../src/config/index.js");
    assert.throws(
      () => loadConfig(),
      /Eksik yapılandırma alanları: GITHUB_REPO_OWNER, GITHUB_REPO_NAME/
    );
  });

  test("boş string değerleri eksik sayar", async () => {
    process.env.GITHUB_TOKEN = "";
    process.env.GITHUB_REPO_OWNER = "  ";
    const { loadConfig } = await import("../src/config/index.js");
    assert.throws(
      () => loadConfig(),
      /Eksik yapılandırma alanları: GITHUB_TOKEN, GITHUB_REPO_OWNER, GITHUB_REPO_NAME/
    );
  });

  test("tüm alanlar doluysa config döner", async () => {
    process.env.GITHUB_TOKEN = "ghp_test123";
    process.env.GITHUB_REPO_OWNER = "testuser";
    process.env.GITHUB_REPO_NAME = "chatlogs";

    const { loadConfig } = await import("../src/config/index.js");
    const config = loadConfig();

    assert.equal(config.githubToken, "ghp_test123");
    assert.equal(config.repoOwner, "testuser");
    assert.equal(config.repoName, "chatlogs");
  });

  test("varsayılan değerler uygulanır", async () => {
    process.env.GITHUB_TOKEN = "ghp_test123";
    process.env.GITHUB_REPO_OWNER = "testuser";
    process.env.GITHUB_REPO_NAME = "chatlogs";

    const { loadConfig } = await import("../src/config/index.js");
    const config = loadConfig();

    assert.equal(config.pushIntervalMinutes, 15);
    assert.equal(config.minFollowers, 10000);
  });

  test("özel değerler varsayılanları ezer", async () => {
    process.env.GITHUB_TOKEN = "ghp_test123";
    process.env.GITHUB_REPO_OWNER = "testuser";
    process.env.GITHUB_REPO_NAME = "chatlogs";
    process.env.PUSH_INTERVAL_MINUTES = "30";
    process.env.MIN_FOLLOWERS = "5000";

    const { loadConfig } = await import("../src/config/index.js");
    const config = loadConfig();

    assert.equal(config.pushIntervalMinutes, 30);
    assert.equal(config.minFollowers, 5000);
  });

  test("streamers.json yüklenir", async () => {
    process.env.GITHUB_TOKEN = "ghp_test123";
    process.env.GITHUB_REPO_OWNER = "testuser";
    process.env.GITHUB_REPO_NAME = "chatlogs";

    const { loadConfig } = await import("../src/config/index.js");
    const config = loadConfig();

    assert.ok(Array.isArray(config.streamers));
    assert.ok(config.streamers.length > 0);
    assert.ok(typeof config.streamers[0] === "string");
  });

  test("geçersiz streamers.json hata fırlatır", async () => {
    // streamers.json'ı geçersiz yap
    const streamersPath = join(process.cwd(), "config", "streamers.json");
    const original = readFileSync(streamersPath, "utf-8");
    writeFileSync(streamersPath, JSON.stringify({ wrong: true }));

    try {
      process.env.GITHUB_TOKEN = "ghp_test123";
      process.env.GITHUB_REPO_OWNER = "testuser";
      process.env.GITHUB_REPO_NAME = "chatlogs";

      const { loadConfig } = await import("../src/config/index.js");
      assert.throws(() => loadConfig(), /streamers.*array olmalı/);
    } finally {
      // Orijinali geri yükle
      writeFileSync(streamersPath, original);
    }
  });

  test("streamers.json yoksa hata fırlatır", async () => {
    // streamers.json'ı geçici olarak kaldır
    const streamersPath = join(process.cwd(), "config", "streamers.json");
    const original = readFileSync(streamersPath, "utf-8");
    rmSync(streamersPath);

    try {
      process.env.GITHUB_TOKEN = "ghp_test123";
      process.env.GITHUB_REPO_OWNER = "testuser";
      process.env.GITHUB_REPO_NAME = "chatlogs";

      const { loadConfig } = await import("../src/config/index.js");
      assert.throws(() => loadConfig(), /Streamers dosyası bulunamadı/);
    } finally {
      // Orijinali geri yükle
      writeFileSync(streamersPath, original);
    }
  });

  test("PUSH_INTERVAL_MINUTES doğrulanır (1-59 tam sayı)", async () => {
    process.env.GITHUB_TOKEN = "ghp_test123";
    process.env.GITHUB_REPO_OWNER = "testuser";
    process.env.GITHUB_REPO_NAME = "chatlogs";
    const { loadConfig } = await import("../src/config/index.js");

    for (const bad of ["abc", "0", "60", "15.5", "-1", "  "]) {
      process.env.PUSH_INTERVAL_MINUTES = bad;
      assert.throws(() => loadConfig(), /PUSH_INTERVAL_MINUTES/, `değer: ${JSON.stringify(bad)}`);
    }

    process.env.PUSH_INTERVAL_MINUTES = "15";
    assert.doesNotThrow(() => loadConfig());
  });

  test("MIN_FOLLOWERS doğrulanır (0 ve üzeri tam sayı)", async () => {
    process.env.GITHUB_TOKEN = "ghp_test123";
    process.env.GITHUB_REPO_OWNER = "testuser";
    process.env.GITHUB_REPO_NAME = "chatlogs";
    const { loadConfig } = await import("../src/config/index.js");

    for (const bad of ["abc", "-5", "3.5", "1e3"]) {
      process.env.MIN_FOLLOWERS = bad;
      assert.throws(() => loadConfig(), /MIN_FOLLOWERS/, `değer: ${JSON.stringify(bad)}`);
    }

    process.env.MIN_FOLLOWERS = "0";
    assert.equal(loadConfig().minFollowers, 0);
    process.env.MIN_FOLLOWERS = "5000";
    assert.equal(loadConfig().minFollowers, 5000);
  });
});
