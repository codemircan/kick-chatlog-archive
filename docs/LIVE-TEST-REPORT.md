# Faz 9 — Canlı Test Raporu (Manuel Doğrulama)

Bu rapor, proje boyunca yapılan **canlı (gerçek servislerle) kabul
testlerinin** ve **birim test suite'inin** kanıtlarını toplar.

## Test ortamı

| | |
|---|---|
| İşletim sistemi | Windows Server (win32), PowerShell |
| Node.js | v26.13.0 |
| npm | 11.20.0 |
| Tarih | 2026-12-03 |
| Hedef repo | `codemircan/kick-chatlog-archive` (public, `master`) |
| Kick test kanalı | `paymoneywubby` (chatroom 55611130, channel 55899510) |

> Not: `npx` bu sistemde execution policy nedeniyle engelli — komutlar
> `cmd /c "npm ..."` ile çalıştırılır.

---

## 1. Birim test suite'i

```powershell
npm test        # = node --test test/
```

**Sonuç: 117/117 test geçti, 0 başarısız** (2026-12-03, `b155cd8` sonrası).

| Dosya | Test | Kapsam |
|---|---:|---|
| `test/app.test.js` | 25 | Faz 8 entegrasyon: config doğrulama, start, flush, pushJob, stop, stats |
| `test/collector.test.js` | 11 | Faz 4: `normalizeMessage` + `createCollector` |
| `test/config.test.js` | 9 | Faz 2: `loadConfig` zorunlu alanlar/varsayılanlar, `streamers.json` |
| `test/github.test.js` | 20 | Faz 6: **Mock GitHub API** (mock octokit: create/update, 401/403/404/409, path traversal) |
| `test/kick-ws.test.js` | 9 | Faz 9: **Mock WebSocket** (aşağıda) |
| `test/kick.test.js` | 7 | Faz 3: parametre doğrulama + `normalizeMessage` |
| `test/scheduler.test.js` | 20 | Faz 7: collect/push/createScheduler/intervalToCron (gerçek cron tetiklemesi dahil) |
| `test/storage.test.js` | 16 | Faz 5: `buildLogDir`, `appendMessages`, `readMessages` |
| **Toplam** | **117** | |

### Mock WebSocket testleri (`test/kick-ws.test.js`, Faz 9)

İki katman mock'lanır: `global fetch` (Kick REST uçları) ve
`centrifugeFactory` (sahte Centrifuge/subscription — `src/kick/listener.js`
test edilebilirlik için enjekte edilebilir):

- REST akışı sırayla çağrılır (kanal → JWT → chat connection), WS URL ve
  JWT ile centrifuge kurulur, `chatrooms.{id}.v2` kanalına abone olunur
- `getToken()` yenileme taze JWT alır (2. auth çağrısı)
- kanal bilgisi 404 → `handle = null`, centrifuge kurulmaz, hata loglanır
- `ChatMessageEvent` → normalize edilmiş mesaj `onMessage`'a gider
  (string ve obje `data` biçimleri)
- chat dışı event türleri (UserBanned vb.) yoksayılır
- bozuk JSON publication uygulamayı çökmez, hata loglanır
- `subscribed`/`disconnected`/`error` olayları loglanır
- çoklu streamer: kanal başına bağımsız bağlantı, doğru etiketleme

### Mock GitHub API testleri (`test/github.test.js`, Faz 6)

Mock octokit ile ağ olmadan: yeni dosya (sha'sız create), güncelleme
(sha'lı update), 401 sahte token, 403 rate limit (sıfırlanma zamanı
dahil), 404 repo, 409 çakışma, 422, path traversal (API çağrısı
yapılmadan reddeder), `pushFiles` kısmi başarı bilgisi.

---

## 2. Canlı kabul testleri (gerçek servisler)

Her fazın canlı testi, o fazın `docs/PHASES.md` kaydıyla birlikte
yürütüldü. Komutlar proje kökünden çalıştırılır.

### Faz 3 — Kick realtime dinleyicisi (`d305bdd`)

- **Komut:** `node live-test.js`
- **Sonuç:** `paymoneywubby` kanalına Centrifugo WS bağlantısı kuruldu;
  **45 saniyede 61 mesaj** gerçek zamanlı alındı.
- **Kanıt:** Eski Pusher protokolünün terk edildiği, yeni akışın
  (kanal bilgisi → JWT → chat connection → WS → abonelik →
  `App\Events\ChatMessageEvent`) doğrulandığı bu testte kesinleşti.

### Faz 4 — Collector normalizasyon (`63ca860`)

- **Komut:** `node e2e-test.js`
- **Sonuç:** Canlı akışta **193 mesaj** toplandı; hepsi şemaya uygun
  doğrulandı (`channel`, `user`, `message`, `timestamp` ISO 8601,
  `reply`).

### Faz 5 — Storage yerel yazma (`9785bb4`)

- **Komut:** `node e2e-test.js` (storage aşaması)
- **Sonuç:** Canlı akışta **26 → 31 mesaj** arasında `messages.json` +
  `messages.md` dosyalarına yazıldı; `readMessages` ile geri okunarak
  **round-trip doğrulandı** (yerel dosya içeriği şemaya uygun: `true`).

### Faz 6 — GitHub push (`23bee80`)

- **Komut:** `$env:GITHUB_TOKEN = (gh auth token); node live-push-test.js`
- **Sonuç:**
  1. Sahte token → `GitHub token geçersiz veya yetkisiz (401)` hatası ✓
  2. Geçerli token → dosya push edildi (`created=true`, sha `a58494c`) ✓
  3. GitHub'dan GET ile içerik doğrulandı (içerik eşit: `true`) ✓
  4. sha'lı güncelleme çalıştı (`created=false`) ✓
  5. Test dosyası silindi ✓
- **GitHub commit geçmişi (API ile):** `fbd4674` (push) → `241e2db`
  (update) → `09d7a8c` (cleanup) — commit mesajı biçimi
  `chatlogs: _faz6-test - 2026-12-03` ✓

### Faz 7 — Scheduler (`efbbffb`)

- **Komut:** `node live-scheduler-test.js`
- **Sonuç: 11/11 kontrol geçti:**
  - varsayılan `*/15 * * * *` kaydı (`task.cronExpression`) ✓
  - `runNow()` job çağrısı ✓
  - gerçek cron tetiklemesi (her saniye: 2 tetikleme) ✓
  - job hatası yutuldu + loglandı + cron çalışmaya devam etti ✓
  - `stop()` sonrası tetikleme yok → `start()` sonrası tekrar ✓

### Faz 8 — Entegrasyon (`b155cd8`)

- **Komut:** `$env:GITHUB_TOKEN = (gh auth token); $env:GITHUB_REPO_OWNER = "codemircan"; $env:GITHUB_REPO_NAME = "kick-chatlog-archive"; node live-app-test.js`
- **Sonuç: 17/17 kontrol geçti:**

  **Aşama A — `npm start` + graceful shutdown:**
  - startup logları (repo, streamerlar, push aralığı, staging) ✓
  - **10 kanal Kick'e bağlandı** ✓
  - `q`+Enter ile kapanış mesajı + **çıkış kodu 0** ✓
    (Windows'ta `child.kill()` sinyal handler'ı tetiklemediği için
    stdin `q` aynı `stop()` yolunu kullanır; SIGINT/SIGTERM
    handler'ları `src/index.js`'te tanımlıdır)

  **Aşama B — uçtan uca (kick → disk → cron → GitHub):**
  - canlı kanal `paymoneywubby` seçildi (API ile canlılık sorgusu) ✓
  - **44 gerçek mesaj** toplandı, 6 flush ile yerel staging'e yazıldı ✓
  - cron `*/1` tetiklendi → **2 dosya GitHub'a push** ✓
  - GitHub'da `messages.json` (40 mesaj, push anındaki içeriğin yerel
    dosyanın prefix'i olduğu doğrulandı) + `messages.md` ✓
  - commit biçimi: `chatlogs: paymoneywubby - 2026-12-03` ✓
  - uygulama durduruldu, GitHub test dosyaları temizlendi ✓

---

## 3. Yeniden çalıştırma

```powershell
# Birim testler (ağ gerektirmez)
npm test

# Canlı testler — GitHub token gerekli (diske yazılmaz)
$env:GITHUB_TOKEN = (gh auth token)
$env:GITHUB_REPO_OWNER = "codemircan"
$env:GITHUB_REPO_NAME = "kick-chatlog-archive"

node live-test.js          # Faz 3: Kick WS dinleyici
node e2e-test.js           # Faz 4-5: toplama + yerel yazma
node live-push-test.js     # Faz 6: GitHub push (test dosyasını siler)
node live-scheduler-test.js# Faz 7: cron davranışı
node live-app-test.js      # Faz 8: tam akış (npm start + e2e, ~3-4 dk)
```

## 4. Bilinen sınırlamalar

- **Windows sinyalleri:** `child.kill("SIGINT"/"SIGTERM")` handler'ı
  tetiklemez (libuv `TerminateProcess` kullanır) — canlı testte kapanış
  stdin `q` ile doğrulanır; gerçek konsolda Ctrl+C `SIGINT` gönderir ve
  handler çalışır.
- **15 dk push aralığı canlı olarak beklenmedi:** zamanlama Faz 7'de
  hem mock hem gerçek cron ile doğrulandı; Faz 8 e2e'si `*/1` (1 dk)
  ile aynı `pushJob` yolunu kullandı. İlk üretim çalışmasında ilk push
  ≤15 dk içinde gerçekleşir.
- **GitHub test verileri temizlendi:** canlı testlerin push ettiği
  dosyalar doğrulama sonrası silindi (commit geçmişi arşivde kalır).
