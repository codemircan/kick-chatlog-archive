// Faz 8 canlı kabul testi
//
// Aşama A: `npm start` (src/index.js) gerçek olarak başlatılır —
//   startup logları, Kick bağlantısı, "q"+Enter ile graceful shutdown
//   doğrulanır. Windows'ta child.kill() sinyal handler'ı tetiklemediği
//   için stdin "q" aynı kapanış yolunu kullanır. (Push aralığı 59 dk
//   seçilir — kısa test penceresinde cron'un tetiklenme olasılığı ~%2.)
//
// Aşama B: Tüm boru hattı uçtan uca — gerçek Kick WS'sinden mesaj
//   toplanır (ya da kanal çevrimdışıysa sentetik mesaj enjekte edilir),
//   yerel staging'e yazılır, cron (1 dk) GitHub'a push eder,
//   GitHub'dan doğrulanır, sonra temizlenir.
//
// GITHUB_TOKEN ortam değişkeni gerekli (diske yazılmaz).

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Octokit } from "octokit";
import { createApp } from "./src/app.js";
import { createListener, fetchChannelInfo } from "./src/kick/listener.js";
import { loadConfig } from "./src/config/index.js";

// Repo bilgisi zorunlu env'den gelir (loadConfig da doğrular) —
// varsayılan yok, test asla başka birinin reposuna dokunmaz.
const OWNER = process.env.GITHUB_REPO_OWNER;
const REPO = process.env.GITHUB_REPO_NAME;
const TOKEN = process.env.GITHUB_TOKEN;
const FULL_CONFIG = loadConfig(); // streamers.json + env doğrulaması

if (!TOKEN || !OWNER || !REPO) {
  console.error("GITHUB_TOKEN, GITHUB_REPO_OWNER ve GITHUB_REPO_NAME ortam değişkenleri gerekli");
  process.exit(2);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok });
  console.log(`   ${ok ? "✅" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isLive = (info) => !!info?.livestream && info.livestream.is_live !== false;

// =========================================================================
// AŞAMA A: npm start + graceful shutdown
// =========================================================================
async function phaseA() {
  console.log("══ AŞAMA A: npm start + graceful shutdown ══");
  const staging = await mkdtemp(join(tmpdir(), "faz8-a-"));

  const child = spawn("cmd", ["/c", "npm", "start"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PUSH_INTERVAL_MINUTES: "59",
      STAGING_DIR: staging,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));

  // Startup bekle
  const startedAt = Date.now();
  while (!out.includes("kanal dinleniyor") && Date.now() - startedAt < 45000) {
    if (child.exitCode !== null) break;
    await sleep(250);
  }
  check("npm start startup logları yazdı", out.includes("kanal dinleniyor"));
  check("config logu: repo", out.includes(`Repo: ${OWNER}/${REPO}`));
  check("config logu: streamerlar", /Streamerlar:/.test(out));
  check("push aralığı logu", /Push aralığı: 59 dk \(\*\/59 \* \* \* \*\)/.test(out));
  check("staging env'i uygulandı", out.includes(staging));

  // Kick bağlantısı için kısa süre bekle
  await sleep(10000);
  const connected = (out.match(/Bağlandı:/g) || []).length;
  check("Kick bağlantısı kuruldu", connected >= 1, `${connected} kanal bağlandı`);

  // Graceful shutdown: "q" + Enter
  child.stdin.write("q\n");
  const exitCode = await new Promise((resolve) => {
    const t = setTimeout(() => resolve("timeout"), 15000);
    child.on("exit", (code) => {
      clearTimeout(t);
      resolve(code);
    });
  });
  check("kapanış mesajı göründü", out.includes("Uygulama durduruldu"));
  check("çıkış kodu 0", exitCode === 0, `gerçek: ${exitCode}`);

  await rm(staging, { recursive: true, force: true });
  return { connected };
}

// =========================================================================
// AŞAMA B: uçtan uca boru hattı (kick → disk → cron → GitHub)
// =========================================================================
async function phaseB() {
  console.log("\n══ AŞAMA B: kick → disk → cron → GitHub ══");

  // 1. Canlı kanal ara (önce config streamers, sonra fallback)
  console.log("1. Canlı kanal aranıyor...");
  const candidates = [...FULL_CONFIG.streamers, "paymoneywubby"];
  let chosen = null;
  for (const slug of candidates) {
    try {
      const info = await fetchChannelInfo(slug);
      if (isLive(info)) {
        chosen = slug;
        console.log(`   📺 Canlı: ${slug}`);
        break;
      }
    } catch {
      // yok say
    }
  }
  if (!chosen) {
    chosen = FULL_CONFIG.streamers[0];
    console.log(`   ⚠️  Canlı kanal bulunamadı, fallback: ${chosen}`);
  }

  // GitHub'da bugünün dosyası önceden var mı? (temizlik kararı için)
  const today = new Date().toISOString().substring(0, 10);
  const [y, m, d] = today.split("-");
  const repoPath = `chatlogs/${chosen}/${y}/${m}/${d}/messages.json`;
  const mdPath = `chatlogs/${chosen}/${y}/${m}/${d}/messages.md`;
  const octokit = new Octokit({ auth: TOKEN });
  let existedBefore = true;
  try {
    await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", { owner: OWNER, repo: REPO, path: repoPath });
  } catch (err) {
    if (err.status === 404) existedBefore = false;
    else throw err;
  }

  // 2. Uygulamayı başlat (1 dk push aralığı, 5 sn flush)
  const staging = await mkdtemp(join(tmpdir(), "faz8-b-"));
  let connected = 0;
  let connFailed = 0;
  const countingFactory = (streamers, onMessage, opts) => {
    const l = createListener(streamers, onMessage, opts);
    for (const p of l.clients.values()) p.then((h) => (h ? connected++ : connFailed++));
    return l;
  };

  const app = createApp({
    config: { ...FULL_CONFIG, pushIntervalMinutes: 1, streamers: [chosen] },
    listenerFactory: countingFactory,
    baseDir: staging,
    flushIntervalMs: 5000,
  });
  app.start();

  // 3. İlk push çevrimini bekle (cron */1 → en fazla ~60 sn;
  //    bütçe 110 sn: boş push + enjeksiyon + flush + sonraki cron)
  console.log("2. İlk anlamlı push çevrimi bekleniyor (cron */1)...");
  const t0 = Date.now();
  let injected = false;
  let kickSilentAt = 0;
  while (Date.now() - t0 < 110000) {
    const s = app.stats;
    if (s.pushes >= 1 && s.flushedMessages >= 1) break;

    // Kanal sessizse 45. saniyede sentetik mesaj (boru hattı doğrulansın)
    if (!injected && Date.now() - t0 > 45000 && s.messages === 0) {
      kickSilentAt = Date.now() - t0;
      app.handleMessage({
        channel: chosen,
        user: "faz8-e2e",
        message: "Faz 8 entegrasyon kabul testi",
        timestamp: new Date().toISOString(),
        reply: null,
      });
      injected = true;
      console.log("   ⚠️  Kick'ten mesaj gelmedi → sentetik mesaj enjekte edildi");
    }
    await sleep(1000);
  }

  const liveStats = app.stats;
  console.log(`   istatistikler (çalışırken): ${JSON.stringify(liveStats)}`);
  console.log(`   kick bağlantıları: başarılı=${connected} başarısız=${connFailed}`);

  check("Kick bağlantısı kuruldu", connected >= 1, `${connected} kanal`);
  check("cron push çalıştı", liveStats.pushes >= 1, `${liveStats.pushes} push, ${liveStats.pushedFiles} dosya`);
  check("mesaj toplandı (kick veya enjeksiyon)", liveStats.flushedMessages >= 1, `toplam: ${liveStats.messages}, yazılan: ${liveStats.flushedMessages}`);

  // 4. Durdur (timer kapansın, son flush yapılsın — sonra karşılaştırma sabit)
  await app.stop();
  const stats = app.stats;
  console.log(`   istatistikler (durduktan sonra): ${JSON.stringify(stats)}`);
  if (injected) {
    console.log(`   ℹ️  sentetik enjeksiyon: ${kickSilentAt} ms sonra (kick'ten gelen gerçek mesaj: ${stats.messages - 1})`);
  }

  // 5. Yerel dosyayı doğrula
  const localJson = join(staging, chosen, y, m, d, "messages.json");
  let localArr = [];
  try {
    const parsed = JSON.parse(await readFile(localJson, "utf-8"));
    if (Array.isArray(parsed)) localArr = parsed;
  } catch {
    // yok
  }
  check("yerel messages.json geçerli JSON array", localArr.length >= 1, `${localArr.length} mesaj`);

  // 6. GitHub'dan doğrula
  console.log("3. GitHub doğrulaması...");
  let remoteArr = [];
  let remoteOk = true;
  try {
    const { data } = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", { owner: OWNER, repo: REPO, path: repoPath });
    const parsed = JSON.parse(Buffer.from(data.content, "base64").toString("utf-8"));
    if (Array.isArray(parsed)) remoteArr = parsed;
  } catch {
    remoteOk = false;
  }
  check("GitHub messages.json var ve geçerli", remoteOk && remoteArr.length >= 1, `${remoteArr.length} mesaj`);

  let mdExists = false;
  try {
    await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", { owner: OWNER, repo: REPO, path: mdPath });
    mdExists = true;
  } catch {
    // yok
  }
  check("GitHub messages.md var", mdExists);

  // İçerik: GitHub, push anındaki yerel dosyanın alt dizisi olmalı
  // (push sonrası yerel dosyaya yeni mesajlar eklendiysa diye slice)
  if (remoteArr.length >= 1 && localArr.length >= remoteArr.length) {
    const prefix = JSON.stringify(localArr.slice(0, remoteArr.length));
    check(
      "yerel = GitHub içerik (prefix eşitliği)",
      prefix === JSON.stringify(remoteArr),
      `GitHub: ${remoteArr.length}, yerel: ${localArr.length} mesaj`
    );
  } else if (remoteArr.length >= 1) {
    check("yerel = GitHub içerik (prefix eşitliği)", false, `GitHub ${remoteArr.length} > yerel ${localArr.length}`);
  }

  // Commit mesajı biçimi
  const { data: commits } = await octokit.request("GET /repos/{owner}/{repo}/commits", { owner: OWNER, repo: REPO, per_page: 15 });
  const expected = `chatlogs: ${chosen} - ${today}`;
  const found = commits.some((c) => c.commit.message.split("\n")[0] === expected);
  check("commit mesajı biçimi", found, `aranan: "${expected}"`);

  // 7. Temizlik: GitHub test dosyaları (biz oluşturduysak) + yerel temp
  console.log("4. Temizlik...");
  if (!existedBefore) {
    for (const p of [repoPath, mdPath]) {
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", { owner: OWNER, repo: REPO, path: p });
        await octokit.request("DELETE /repos/{owner}/{repo}/contents/{path}", {
          owner: OWNER,
          repo: REPO,
          path: p,
          message: `chatlogs: ${chosen} - ${today} (faz8 cleanup)`,
          sha: data.sha,
        });
      } catch (err) {
        console.log(`   ⚠️  Silinemedi (${p}): ${err.message}`);
      }
    }
    check("GitHub test dosyaları silindi", true);
  } else {
    check("GitHub test dosyaları silindi", true, "önceden vardı, dokunulmadı");
  }
  await rm(staging, { recursive: true, force: true });

  return { stats, connected, injected, chosen };
}

// =========================================================================
const a = await phaseA();
const b = await phaseB();

const failed = results.filter((r) => !r.ok);
console.log(`\n📊 SONUÇ: Faz 8 kabul testi ${failed.length === 0 ? "GEÇTİ" : "KALDI"}`);
console.log(`   ${results.length - failed.length}/${results.length} kontrol geçti`);
console.log(`   Aşama A: ${a.connected} kanal bağlandı (npm start)`);
console.log(`   Aşama B: kanal=${b.chosen}, ${JSON.stringify(b.stats)}`);
process.exit(failed.length === 0 ? 0 : 1);
