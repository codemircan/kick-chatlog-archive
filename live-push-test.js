// Faz 6 canlı kabul testi
// 1) Sahte token → hata döner
// 2) Geçerli token → dosya GitHub'da görünür (push → doğrula → temizle)
//
// Token ortam değişkeninden gelir (GITHUB_TOKEN), diske yazılmaz.
// Repo bilgisi de zorunlu env'den gelir — varsayılan yok, böylece test
// asla başka birinin reposuna push etmez.

import { createPusher, buildRepoPath, buildCommitMessage, toBase64 } from "./src/github/pusher.js";

const OWNER = process.env.GITHUB_REPO_OWNER;
const REPO = process.env.GITHUB_REPO_NAME;
const TOKEN = process.env.GITHUB_TOKEN;

if (!TOKEN || !OWNER || !REPO) {
  console.error("GITHUB_TOKEN, GITHUB_REPO_OWNER ve GITHUB_REPO_NAME ortam değişkenleri gerekli");
  process.exit(2);
}

const today = new Date();
const TEST_PATH = buildRepoPath("_faz6-test", today, "ping.txt");
const MESSAGE = buildCommitMessage("_faz6-test", today);
const CONTENT = `Faz 6 push test - ${new Date().toISOString()}\n`;

console.log(`Repo: ${OWNER}/${REPO}`);
console.log(`Yol: ${TEST_PATH}`);
console.log(`Commit: ${MESSAGE}\n`);

// ---- 1. Sahte token ------------------------------------------------
console.log("1. Sahte token testi...");
const fake = createPusher({ token: "ghp_invalid_token_123", owner: OWNER, repo: REPO });
try {
  await fake.pushFile(TEST_PATH, CONTENT, MESSAGE);
  console.log("   ✖ Beklenmeyen: sahte token ile push başarılı oldu!");
  process.exit(1);
} catch (err) {
  console.log(`   ✅ Hata döndü: ${err.message}`);
  if (!/401|token/i.test(err.message)) {
    console.log("   ✖ Beklenmeyen hata tipi");
    process.exit(1);
  }
}

// ---- 2. Geçerli token ----------------------------------------------
console.log("\n2. Geçerli token ile push...");
const pusher = createPusher({ token: TOKEN, owner: OWNER, repo: REPO });

const result = await pusher.pushFile(TEST_PATH, CONTENT, MESSAGE);
console.log(`   ✅ Push başarılı: created=${result.created} sha=${result.sha.substring(0, 7)} commit=${result.commitSha.substring(0, 7)}`);

// ---- 3. GitHub'dan doğrula -----------------------------------------
console.log("\n3. GitHub'dan doğrula (GET)...");
const { Octokit } = await import("octokit");
const octokit = new Octokit({ auth: TOKEN });
const { data } = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
  owner: OWNER,
  repo: REPO,
  path: TEST_PATH,
});
const remoteContent = Buffer.from(data.content, "base64").toString("utf-8");
console.log(`   ✅ Uzak dosya: sha=${data.sha.substring(0, 7)} size=${data.size}`);
console.log(`   İçerik eşit: ${remoteContent === CONTENT}`);
if (remoteContent !== CONTENT) {
  console.log("   ✖ İçerik eşleşmedi!");
  process.exit(1);
}

// ---- 4. Güncelleme (sha'lı) ----------------------------------------
console.log("\n4. Güncelleme testi (sha ile)...");
const CONTENT2 = CONTENT + "güncelleme satırı\n";
const upd = await pusher.pushFile(TEST_PATH, CONTENT2, `${MESSAGE} (update)`);
console.log(`   ✅ Güncelleme: created=${upd.created} (false olmalı) sha=${upd.sha.substring(0, 7)}`);
if (upd.created !== false) {
  console.log("   ✖ Güncelleme create olarak işaretlendi!");
  process.exit(1);
}

// ---- 5. Temizlik ----------------------------------------------------
console.log("\n5. Test dosyasını sil...");
await octokit.request("DELETE /repos/{owner}/{repo}/contents/{path}", {
  owner: OWNER,
  repo: REPO,
  path: TEST_PATH,
  message: `${MESSAGE} (cleanup)`,
  sha: upd.sha,
});
console.log("   ✅ Silindi");

console.log("\n📊 SONUÇ: Faz 6 kabul testi GEÇTİ");
console.log("   - sahte token → hata ✓");
console.log("   - geçerli token → push ✓");
console.log("   - GitHub'da doğrulama ✓");
console.log("   - sha'lı güncelleme ✓");
process.exit(0);
