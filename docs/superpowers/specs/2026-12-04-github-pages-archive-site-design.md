# Tasarım — GitHub Pages Arşiv Sitesi (Görüntüleme + Tüm Geçmiş Arama)

Tarih: 2026-12-04
Durum: onay bekliyor (builder-check soruları yanıtlandı — bkz. Kararlar)

## Niyet / Neden

Kick sohbet arşivini (`chatlogs/<kanal>/<yıl>/<ay>/<gün>/messages.json`)
tarayıcıda gezilebilir ve **tüm geçmişte aranabilir** hale getirmek.
Sıfır maliyet, sıfır altyapı: site GitHub Pages'te statik yayınlanır,
veri doğrudan bu repodan okunur.

**Cevaplanan temel soru:** Veri formatı değiştirilmeyecek. Kayıt zaten
`messages.json` (JSON array) + `messages.md`; web sitesi için ideal olan
json'dur. `.md` insan-okur türetilmiş dosya olarak kalır, site onu
kullanmaz. Mevcut push hattına, uygulama koduna **hiç dokunulmaz**.

## Hedefler

- Kanala ve güne göre görüntüleme (sohbet akışı gibi okunabilir)
- **Tüm geçmişte metin araması** (kullanıcının seçtiği karar)
- Site, yeni push'landıkça kendiliğinden güncellenir (veri canlı okunur)
- Sıfır maliyet; ücretsiz GitHub Pages
- Veri büyüdükçe kullanılabilir kalır (ilererleme göstergeli, iptal edilebilir arama)
- Temel mobil uyumluluk

## Hedef Dışı (Non-goals)

- Kimlik doğrulama / private repo desteği (Pages ücretsiz planda public repo ile çalışır; repo zaten public)
- Canlı güncelleme (sayfa yenilenince güncel veri gelir; websocket/sse yok)
- Düzenleme, yorum, etkileşim
- Sunucu tarafı arama indeksi üretimi (v1'de istemci tarafı arama; ileride gerekirse eklenir)
- Uygulama kodunda (`src/`) değişiklik
- Veri formatında değişiklik

## Kısıtlar

- GitHub Pages ücretsiz plan: yalnızca public repo (durum: public ✓)
- GitHub REST API (liste için Trees API): **doğrulanmış** — kimliksiz 60 istek/saat/IP, CORS `access-control-allow-origin: *`
- `raw.githubusercontent.com`: **doğrulanmış** — CORS `access-control-allow-origin: *` (dosya içeriği okuma için)
- Site build adımı olmayacak (GitHub Pages doğrudan statik dosya yayınlar)
- `npm test` yeşil kalmalı (141 test); yeni testler `test/` içinde

## Yaklaşımlar (seçim öncesi değerlendirilenler)

| # | Yaklaşım | Artıları | Eksileri |
|---|---|---|---|
| A | Pages kaynağı = repo kökü; site `index.html` kökte; veri aynı-origin (`./chatlogs/...`); dizin listelemesi Pages otomatik HTML index'inden | CORS/rate-limit yok | Kök dizine site dosyası karışır; Pages otomatik dizin listesi belgesiz/kırılgan |
| **B (seçildi)** | Pages kaynağı = `/docs`; site `docs/` içinde; liste Trees API'den, içerik `raw.githubusercontent.com`'dan | Kök temiz kalır; yalnızca resmi, CORS destekli uçlar; uygulama koduna dokunulmaz | Liste için API: 60 istek/saat/IP (ETag + localStorage önbelleği ile azaltılır) |
| C | B + uygulamanın push sırasında `manifest.json` üretmesi | B'nin artıları + rate-limit derdi tamamen kalkar | Uygulama kodu değişir (push hattı + testler); B'nin limiti kişisel kullanım için zaten yeterli → ileride gerekirse eklenir |
| D | Harici arama servisi (Algolia vb.) | Büyük veride hızlı | Ücretli; abartılı |

**Seçim: B.** Kullanıcı yol 1'i (aynı repoda statik site) ve tüm
geçmiş aramasını seçti. B, yol 1'in en temiz biçimi: site dosyaları
`docs/` içinde ayrışır, veri resmi ve CORS destekli uçlardan okunur,
uygulama koduna ve veri formatına hiç dokunulmaz. A'nın belgesiz dizin
listesi ve kök kirliliği, C'nin uygulama değişikliği (limit şimdilik
yeterli) ve D'nin maliyeti elenmiştir.

## Mimari (seçilen yolun ayrıntıları)

### Dosya düzeni

```
docs/
  index.html        # tek sayfa uygulaması (hash routing)
  assets/app.js     # mantık (mümkün olduğunca saf fonksiyonlar)
  assets/style.css  # koyu tema, sohbet akışı görünümü
  .nojekyll         # Jekyll işlemesini kapat (hızlı, öngörülebilir yayın)
  *.md              # mevcut proje dokümanları (yan etki olarak yayınlanır, zararsız)
```

Pages ayarı: repo → Settings → Pages → Source: **Deploy from a branch →
master → /docs** (gh API ile de açılabilir). Yayın: `master`'a push →
~1 dakikada canlıya çıkar. URL: `https://codemircan.github.io/kick-chatlog-archive/`

### Veri akışı

1. **Listeleme (dosya ağacı):** `GET https://api.github.com/repos/codemircan/kick-chatlog-archive/git/trees/master?recursive=1`
   → `chatlogs/*/*/messages.json` yolları süzülür → kanallar, günler.
   - ETag (`If-None-Match`) + localStorage önbelleği (varsayılan 10 dk TTL)
     ile 60 istek/saat limiti rahatça karşılanır (seans başına ~1 liste çağrısı).
   - `truncated: true` gelirse v1'de kullanıcıya açıklayıcı hata gösterilir;
     çözüm yolu (C yolu: manifest) ileride eklenir. (Şu an 89 giriş —
     listing tarafı sorun değil; asıl büyüme içerikte, arama bölümü
     onu ele alıyor.)
2. **İçerik okuma:** `https://raw.githubusercontent.com/codemircan/kick-chatlog-archive/master/chatlogs/...`
   → CORS `*` doğrulandı. API rate limitine tabi değildir (CDN).
3. **Hiçbir yerde token kullanılmaz** — site salt-okunur public veri okur.
   (GITHUB_TOKEN siteye asla konmaz.)

### Arama (tüm geçmiş — boyut güvenli tasarım)

**Sorun (builder-check ile ölçüldü):** tek kanal-gün dosyası 4.2 MB /
26.523 mesaj olabiliyor; 7 günde toplam 5.4 MB. Aynı hızda tüm geçmiş
araması bir ayda ~150+ MB veri çekecek — "her şeyi bellekte tut"
tasarımı sitenin haftalar içinde ölmesine yol açardı.

**Çözüm — tarama ile önbellek ayrımı (sınırsız kapsam, sınırlı bellek):**

1. **Akışlı tarama:** dosyalar **en yeniden eskiye** sırayla, partiler
   (ör. 8'li) halinde çekilir → JSON parse → eşleşmeler çıkar → ham
   içerik **ayrılır (discard)**. Bellek kullanımı toplam veriye değil,
   yalnızca **eşleşmelere** bağlıdır (tipik olarak çok küçük). Aranan
   kapsam yine **tüm geçmiş** — kullanıcı kararı korunur.
2. **Sonuçlar anında akar:** ilk eşleşmeler saniyeler içinde görünür
   (en yeni günler önce tarandığı için), ilerleme göstergesi "312/1240
   gün" biçiminde sürer; **İptal** her an çalışır (AbortController ile
   partiler durdurulur).
3. **Sınırlı tekrar-arama önbelleği:** ham dosya içeriği yalnızca LRU
   önbellekte tutulur, **bayt bütçeli** (varsayılan 32 MB, ayarlanabilir).
   Bütçe aşılınca en eski gün bırakılır → ikinci arama hızlı, bellek
   asla şişmez. (Eşleşmeler bayt bütçesinden bağımsız, sonuç kümesidir.)
4. **Güvenlik ağı:** tarama sırasında `truncated`/ağ hatasında taranan
   kısmı koru + "devam et" ile bitir; sonuç sayısı DOM'u şişmesin diye
   ilk 500 gösterilir + "daha fazla".
5. Sorgu boş/çok kısa ise (≤2 karakter) arama çalışmaz.

**İleride (v1 dışı):** veri daha da büyürse C yolu — push sırasında
üretilen arama indeksi (taramayı tamamen ortadan kaldırır).

### Görünümler (hash routing)

- `#/` — Ana sayfa: istatistik (kanal sayısı, tarih aralığı, dosya
  sayısı), kanal listesi, arama kutusu
- `#/kanal/<ad>` — Kanal: gün listesi (yeniden eskiye) + son günün akışı
- `#/kanal/<ad>/<yıl>-<ay>-<gün>` — Gün görünümü: tüm mesajlar sırayla
  (kullanıcı, saat, mesaj, varsa yanıt)
- `#/ara?s=<sorgu>&kanal=<ad>` — Arama sonuçları

### UI

- Koyu tema; Türkçe arayüz
- Gün görünümü sohbet akışı gibi: `HH:MM **kullanıcı**: mesaj`
- **Saatler UTC** (kullanıcı kararı): gün dosyaları UTC'ye göre
  bölündüğünden gösterim de UTC olur — gün sınırları asla şaşmaz;
  başlıkta "UTC" ibaresi görünür
- Mobil: tek kolon, arama kutusu üstte
- Boş durumlar: "veri henüz yok" (henüz push edilmiş chatlogs yokken),
  "kanal bulunamadı", "arama sonucu yok", "liste alınamadı (API limiti)" →
  açıklayıcı mesaj + tekrar dene düğmesi

## Test

- `test/site.test.js` (yeni): `docs/assets/` altındaki **saf fonksiyonlar**
  (yol → kanal/gün ayrıştırma, mesaj filtreleme/vurgulama, liste
  süzme, **arama motoru: partili tarama, bayt bütçeli LRU, eşleşme
  çıkarımı**) `node --test` ile test edilir (ESM import ile).
  Büyük-araştırma senaryosu sahte (mock) fetch ile küçük ama
  "150 MB akış" davranışını simüle eden testlerle doğrulanır
  (bellek bütçesi aşımında LRU'nun eskisi bıraktığı, iptalın
  partileri durdurduğu).
- DOM/glue kodu test edilmez (statik site, tarayıcıda doğrulanır).
- Mevcut 141 test bozulmaz; `npm test` toplamı artar.

## Yayına alma (planın parçası)

İnşaatçı (bu planı uygulayan) işin sonunda:

1. `docs/` içeriğini commit'leyip `master`'a push eder (uygulama
   push'larıyla çakışma olursa `git pull --rebase`).
2. GitHub Pages'i açar: `gh api -X POST /repos/codemircan/kick-chatlog-archive/pages -f source[branch]=master -f source[path]=/docs`
   (gh authenticated, `repo` scope mevcut).
3. Canlı URL'yi (`https://codemircan.github.io/kick-chatlog-archive/`)
   doğrular: ana sayfa yüklenir, Trees API çağrısı succeed eder,
   gerçek raw dosyası görüntülenir, boş-veri durumu düzgün görünür.
   (Repoda henüz chatlogs verisi varsa — 7 dosya, 5.4 MB — bir gün
   görünümü ve kısa bir arama da canlıda denenir.)

## Kararlar (kullanıcı onayı ile)

1. Aynı repoda statik site (yol 1) — kullanıcı seçti.
2. Arama **tüm geçmişte** çalışacak — kullanıcı seçti.
3. Veri formatı değişmez (json/md aynen kalır) — tasarımın dayanağı.
4. **Boyut çözümü:** sınırsız kapsam + akışlı tarama + bayt bütçeli
   LRU önbellek (32 MB) — kullanıcı "bu boyut için çözüm" istedi,
   öneri onaylandı.
5. **Saatler UTC** — kullanıcı onayladı (öneri).
6. **Yayına alma plana dahil** — kullanıcı onayladı (öneri):
   push + Pages açma + canlı doğrulama.

## İnşaatçıya bırakılanlar

- Sıfır/az veri durumunda tasarım detayları (skeleton, yükleme animasyonu)
- Parti boyutu / eşzamanlılık sayıları (8 iyi bir başlangıç)
- Vurgu yöntemi (basit `includes` → regex escape)
- Kanal listesi sıralaması (alfabetik varsayılan)

## Gelecekte (v1 dışı, bilgi notu)

- Veri büyürse: C yolu (uygulamanın `manifest.json` üretmesi) ve/veya
  önceden üretilmiş arama indeksi
- `truncated` eşiği yaklaşırsa aynı çözüm
