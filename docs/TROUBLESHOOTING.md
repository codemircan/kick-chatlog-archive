# Sorun Giderme Rehberi

Her bölümde: **belirti → neden → çözüm**. Hata mesajları uygulamanın
gerçek çıktılarıyla eşleşir.

---

## 1. Başlangıç hataları

### `❌ Başlatma hatası: Eksik yapılandırma alanları: GITHUB_TOKEN, ...`

- **Neden:** `.env` dosyası yok ya da zorunlu alanlardan biri boş.
- **Çözüm:** `.env.example`'ı kopyalayıp doldurun:
  `GITHUB_TOKEN`, `GITHUB_REPO_OWNER`, `GITHUB_REPO_NAME` zorunludur.
  Dosyanın proje kökünde olduğundan emin olun.

### `Eksik yapılandırma alanları` — ama `.env` dolu

- **Neden:** `.env` yanlış dizinde veya satır başında/sonunda boşluk var.
- **Çözüm:** `loadConfig()` proje kökündeki `.env`'yi okur. Alanı
  `ANAHTAR=değer` biçiminde, tırnaksız yazın.

### `Streamers dosyası bulunamadı: ...config/streamers.json`

- **Neden:** `config/streamers.json` silinmiş veya taşınmış.
- **Çözüm:** Geri yükleyin:
  ```json
  { "streamers": ["kanal1", "kanal2"] }
  ```

### `streamers.json içinde "streamers" bir array olmalı`

- **Neden:** JSON biçimi hatalı (ör. nesne veya string).
- **Çözüm:** Değer bir **dizi** olmalı: `"streamers": ["a", "b"]`.
  Sonradan virgül eklemeyi unutmayın (`JSON.parse` hatası da aynı
  dosyadan fırlar).

### `Aralık 1-59 arası tam sayı dakika olmalı (alan: 60)`

- **Neden:** `PUSH_INTERVAL_MINUTES` 1–59 dışında (ör. 60, 90, 15.5).
- **Çözüm:** `PUSH_INTERVAL_MINUTES=15` gibi bir tam sayı kullanın.
  (Aralıklar `*/N` cron ifadesine çevrilir; N ≤ 59 olmalı.)

### `Geçersiz PUSH_INTERVAL_MINUTES: "abc" — 1-59 arası tam sayı gerekli (.env dosyası)`

- **Neden:** `.env` içindeki sayısal alan **açılışta** doğrulanıyor
  (`PUSH_INTERVAL_MINUTES` ya da `MIN_FOLLOWERS`); `parseInt` tuzağına
  karşı tam sayı kalıbı aranır — `abc`, `15.5`, `60`, boş değer reddedilir.
- **Çözüm:** İlgili `.env` satırını tam sayı yapın (ör.
  `PUSH_INTERVAL_MINUTES=15`, `MIN_FOLLOWERS=10000`).

### `config.githubToken gerekli` / `config.repoOwner gerekli`

- **Neden:** `createApp()` doğrulaması — `loadConfig()` yerine elle
  verilen config eksik (genelde test senaryosu).
- **Çözüm:** Alanları doldurun ya da `loadConfig()` kullanın.

### Uygulama hiç başlamıyor, çıktı yok

- **Neden:** `node` sürümü eski (package.json `>=22.13.0` ister).
- **Çözüm:** `node -v` kontrol edin, güncelleyin.

---

## 2. GitHub push hataları

Hatalar konsola `📤 Push:` satırlarının arasında
`✖ Push hatası (chatlogs/...): <mesaj>` biçiminde görünür; zamanlanmış
tur ise `❌ Zamanlanmış push hatası: <mesaj>` yazar ve **bir sonraki
turda devam eder** (çökmez).

### `GitHub token geçersiz veya yetkisiz (401)`

- **Neden:** PAT geçersiz, süresi dolmuş veya yetkisi yok.
- **Çözüm:** GitHub → Settings → Developer settings → Tokens sayfasından
  yeni token alın; classic ise `repo` scope'unu, ince ayarlı ise
  hedef repoda *Contents: Read and write* iznini doğrulayın; `.env`'yi
  güncelleyip uygulamayı yeniden başlatın.

### `GitHub rate limit aşıldı (403). Sıfırlanma: 2026-12-03T12:00:00.000Z`

- **Neden:** GitHub API saatlik limiti doldu (aşırı push/çok fazla dosya).
- **Çözüm:** Mesajdaki zamana kadar bekleyin. Kalıcıysa: push aralığını
  büyütün (`PUSH_INTERVAL_MINUTES=30`) veya token'ı PAT (classic)
  ile değiştirin (classic token'larda limit saatlik 5000'dir — bu
  uygulama için fazlasıyla yeterlidir; fine-grained token'larda limit
  daha düşük olabilir).

### `Repo veya dosya bulunamadı (404)`

- **Nedenler (sırayla kontrol edin):**
  1. `GITHUB_REPO_NAME` / `GITHUB_REPO_OWNER` yanlış yazıldı
  2. **Repo henüz oluşturulmadı** — uygulama repo açmaz, mevcut
     repo'ya yazar
  3. Token'ın o repo'ya erişimi yok (private repo + izinsiz token)
- **Çözüm:** Repo URL'sini tarayıcıda açın; `.env` değerlerini
  kontrol edin.

### `Çakışma (409): dosya eşzamanlı değiştirilmiş olabilir — tekrar deneyin`

- **Neden:** Aynı dosya (sha'sı eskimiş) eşzamanlı değiştirildi —
  genelde iki uygulama örneği aynı repo'ya yazarken.
- **Çözüm:** Çalışan ikinci bir `npm start` varsa kapatın. Tek
  örnekte kendiliğinden geçici olabilir; bir sonraki turda düzelir.

### `Doğrulama hatası (422)`

- **Neden:** İçerik veya parametre GitHub tarafından reddedildi
  (ör. çok büyük dosya — 100 MB sınırı).
- **Çözüm:** `✖ Push hatası` satırındaki dosya yolunu kontrol edin;
  sorunlu günün `messages.json` boyutuna bakın.

### `messages.json uzak tarafı geçersiz, birleştirilemedi: ...`

- **Neden:** GitHub'daki dosya bozuk JSON — uygulama birleştirme
  yapamaz ve **üzerine yazmaz** (arşiv kaybı riskine karşı bilinçli
  davranış). Dosya bu turda atlanır, hata raporlanır.
- **Çözüm:** GitHub'da ilgili `messages.json`'u açın; bozuksa karantina
  dosyanızdan (`messages.json.corrupt-<ts>`) ya da geçmiş commit'lerden
  elle restore edin. Bir sonraki turda push kendiliğinden düzelir.

### `⏭ Güncel, atlandı: chatlogs/...` (bilgi)

- **Durum:** Uzak dosya zaten kapsayıcı — birleştirilmiş içerik uzakla
  aynı çıktı, yazım gereksizdi. **Hata değildir**: boş commit önlenir
  ve GitHub arşivi küçülmez.
- **Çözüm:** Gerekmez.

### `GitHub API hatası (403): ...` (rate limit değil)

- **Neden:** Token yetkisi reddedildi (ör. fine-grained token'da
  Contents izni eksik).
- **Çözüm:** Token'a *Contents: Read and write* izni verin veya
  `repo` scope'lu classic PAT kullanın.

### Push logları hiç görünmüyor

- **Kontrol listesi:**
  1. `📤 İlk push: <tarih>` satırındaki zamanı bekleyin — push'lar
     `:00/:15/:30/:45` sınırlarında çalışır (15 dk aralıkta)
  2. Yerelde push edilecek dosya var mı? `chatlogs/` altında en az bir
     `messages.json` olmalı (mesaj toplanmadıysa boş tur `0 dosya` ile
     biter)
  3. `PUSH_INTERVAL_MINUTES` geçerli (1–59) mi? Geçersizse uygulama
     hiç başlamaz.

### GitHub'da dosya var ama eski

- **Neden:** Push çalışıyor ama yeni mesaj henüz yazılmadı (buffer
  30 sn'de bir veya push öncesi flush edilir).
- **Çözüm:** Bir sonraki turu bekleyin; `💾 N mesaj diske yazıldı`
  ve `📤 Push tamamlandı` satırlarını izleyin.

---

## 3. Kick bağlantı hataları

### `❌ Bağlantı hatası (<kanal>): Kanal bilgisi alınamadı (<kanal>): HTTP 404`

- **Neden:** `config/streamers.json` içindeki kullanıcı adı hatalı
  veya kanal silinmiş.
- **Çözüm:** Kick'te kanalın tam kullanıcı adını kontrol edin
  (küçük harf). Kanal tek başına başarısız olur — diğerleri çalışır.

### `Kanal/sohbet odası id'si bulunamadı (<kanal>)`

- **Neden:** Kick API'si kanal döndürdü ama `id`/`chatroom.id` yok
  (geçici API sorunu ya da özel kanal).
- **Çözüm:** Bir süre sonra yeniden deneyin; kalıcıysa kanalı listeden
  çıkarın.

### `Realtime token alınamadı: HTTP 429/503`

- **Neden:** Kick realtime auth servisi geçici olarak erişimi reddetti
  ya da çok istek gönderildi.
- **Çözüm:** Uygulama yeniden dener (yeniden bağlanma döngüsü).
  Kalıcıysa birkaç dakika bekleyip yeniden başlatın.

### `🔌 Bağlantı koptu (<kanal>): ... , yeniden bağlanıyor...`

- **Durum:** Bu bir **uyarıdır**, hata değildir — WebSocket koptu ve
  istemci otomatik yeniden bağlanıyor. JWT ~45 dk'da bir otomatik
  yenilenir (`getToken`).
- **Çözüm:** Gerekmez. Mesajlar bağlantı koparken kaybolur (arşiv
  eksik kalır), uygulama çökmez. Sürekli kopma varsa ağ/güvenlik
  duvarını kontrol edin (`wss://realtime.*.platform.kick.com` ve
  `kick.com` / `web.kick.com` HTTPS uçlarına izin verilmeli).

### `⚠️ Abonelik kaldırıldı (<kanal>): ...`

- **Neden:** Kanal oturumu sunucu tarafından düşürüldü (ör. moderasyon
  eylemi).
- **Çözüm:** Genelde kendiliğinden düzelir; tekrarlarsa uygulamayı
  yeniden başlatın.

### `⚠️ Mesaj işleme hatası (<kanal>): ...`

- **Neden:** Beklenmeyen/gönderisi bozuk bir publication verisi.
- **Çözüm:** Tek mesaj atlanır, akış devam eder. Tekrarlarsa hata
  metnini raporlayın.

### `❌ Hata (<kanal>): ...`

- **Neden:** İstemci katmanı hatası.
- **Çözüm:** Mesajı not edin; bağlantı otomatik yeniden denenir.

### `⚠️ Bağlantı yeniden denenecek (<kanal>) 1/5, 1000ms sonra: ...`

- **Durum:** Bu bir **uyarıdır**, hata değildir — açılışta geçici bir
  sorun oldu (ağ hatası, HTTP 5xx/429), bağlantı üstel beklemeyle
  yeniden deneniyor (varsayılan 5 deneme, 1 sn'den başlayıp 30 sn'ye
  kadar). Kalıcı hatalar (404 kanal yok, 401) yeniden denenmez.
- **Çözüm:** Gerekmez; bağlantı kurulursa `✅ Bağlandı` görünür.
  Denemeler tükenirse `❌ Bağlantı hatası` yazılır ve kanal atlanır
  (diğerleri çalışmaya devam eder).

---

## Yerel yazım (storage) uyarıları

### `🚨 BOZUK messages.json karantinaya alındı: ...messages.json.corrupt-<ts> ...`

- **Neden:** `messages.json` okunamaz JSON'dı (ör. yazım sırasında
  elektrik kesintisi). Uygulama **çökmez**: bozuk dosya
  `messages.json.corrupt-<ts>` olarak kenara alınır (veri kaybolmaz),
  append sıfırdan sürer.
- **Çözüm:** Gerekmez. Mesajlar yeni dosyaya akmaya devam eder;
  karantina dosyasını inceleyip gerekiyorsa elle birleştirebilirsiniz.

### `✖ Kısmi yazım: N mesaj yazıldı, M mesaj buffer'a geri alındı: ...`

- **Neden:** Birden fazla gün/kanal grubundan biri yazılamadı (ör. disk
  dolu, klasör izni). Yazılmış olanlar **tekrar yazılmaz** (çoğalma
  yok); yazılmayanlar buffer'a geri alınır ve sonraki flush'ta denenir.
- **Çözüm:** Mesajdaki hatayı giderin (disk/izin); mesajlar buffer'da
  bekler, bir sonraki flush'ta yazar.

### `⚠️ messages.md yazılamadı (<klasör>): ... — json güncellendi`

- **Neden:** Türetilmiş markdown günlüğü yazılamadı (izni/kilidi olan
  dosya). **json güncellendi** — kaynak gerçeklik güvende.
- **Çözüm:** `messages.md` dosyasının iznini/kilidini kontrol edin;
  md bir sonraki eklemeyi kendiliğinden toparlar (eksik satırlar
  geri gelmez, json doğru kalır).

---

## 4. "Mesaj toplanmıyor"

1. **Kanal yayında mı?** Yayın yapmayan kanala bağlanılır ama mesaj
   gelmez — normal. `live-test.js` ile canlı bir kanalda doğrulayın.
2. **Bağlantı kuruldu mu?** Açılışta `✅ Bağlandı: <kanal>` ve
   `📥 Abone olundu: <kanal>` satırlarını arayın.
3. **Mesaj akıyor ama dosya yok mu?** Buffer 30 saniyede bir (veya
   200 mesajda) diske yazılır; `💾 N mesaj diske yazıldı` satırını
   bekleyin.
4. **Doğrulama:** `node live-test.js` — 45 saniyede gerçek mesaj
   sayısını gösterir (`exit 0` = mesaj geldi).

---

## 5. Windows'a özgü

### `npx` / `npm.ps1 ... running scripts is disabled`

- **Neden:** PowerShell execution policy.
- **Çözüm:** `cmd /c "npm test"` veya `cmd /c "npm start"` kullanın
  (bu depo üzerinde `npm`/`node` doğrudan çalışır).

### `child.kill("SIGINT")` kapanış tetiklemiyor

- **Neden:** Windows'ta `kill()` sinyali doğrudan süreç sonlandırır,
  handler çalışmaz (libuv davranışı).
- **Çözüm:** Gerçek konsolda **Ctrl+C** handler'ı çalıştırır. Uzaktan
  kapanış için stdin üzerinden `q` + `Enter` gönderin (uygulama aynı
  graceful yolu izler).

### Kapanışta "Kapatma hatası"

- **Çözüm:** Son flush sırasında disk erişim sorunu olabilir (klasör
  kilitli/antivirüs). `chatlogs/` üzerinde yazma iznini kontrol edin.

---

## 6. Test ile ilgili

### `npm test` bir yerde asılı kalıyor

- **Neden:** `test/scheduler.test.js` içinde gerçek cron tetiklemesi
  için ~6 sn'lik bilinçli bekleme var.
- **Çözüm:** Bekleyin; toplam süre ~10 sn'dir.

### Canlı script `GITHUB_TOKEN ortam değişkeni gerekli` diyor

```powershell
$env:GITHUB_TOKEN = (gh auth token)     # gh CLI varsa
$env:GITHUB_REPO_OWNER = "your-name"
$env:GITHUB_REPO_NAME = "your-repo"
node live-app-test.js
```

### `npm test` geçiyor ama canlıda bağlanmıyor

- Testler ağ **kullanmaz** (mock). Canlı doğrulama için
  `node live-test.js` çalıştırın; ayrıntılar
  [LIVE-TEST-REPORT.md](LIVE-TEST-REPORT.md).

---

## Hızlı teşhis akışı

```
Uygulama açılmıyor
 ├─ "Eksik yapılandırma" ──────────► .env (3 zorunlu alan)
 ├─ "Aralık 1-59" ────────────────► PUSH_INTERVAL_MINUTES
 └─ "Streamers dosyası" ──────────► config/streamers.json

Açılıyor ama mesaj yok
 ├─ "Bağlantı hatası" ────────────► kanal adı / ağ
 ├─ "Bağlandı" var, sessiz ───────► kanal yayında değil (normal)
 └─ "mesaj diske yazıldı" yok ────► flush bekle (30 sn)

Mesaj var ama GitHub'da yok
 ├─ "İlk push" zamanı gelmedi ────► :00/:15/:30/:45 sınırları
 ├─ "Push tamamlandı: 0 dosya" ───► yerel chatlogs/ boş (muhtemelen yeni)
 ├─ "Güncel, atlandı" ────────────► uzak zaten güncel (normal, hata değil)
 ├─ 401/403/404 ─────────────────► bkz. bölüm 2
 └─ "Push hatası" ────────────────► mesajdaki açıklamaya bakın

Yerel yazım uyarıları
 ├─ "BOZUK messages.json" ────────► karantinaya alındı, append sıfırdan sürer
 ├─ "Kısmi yazım" ───────────────► disk/izin; mesajlar buffer'da bekler
 └─ "messages.md yazılamadı" ─────► dosya izni/kilidi (json güvende)
```
