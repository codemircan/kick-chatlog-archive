# Kurulum Rehberi

Bu rehber sıfırdan çalışır bir kurulum yapar. Süre: ~10 dakika.

## Gereksinimler

| | Minimum |
|---|---|
| Node.js | **v22.13.0+** (`node -v` ile doğrulayın) |
| npm | Node ile gelir |
| GitHub hesabı | Personal Access Token (ince ayarlı önerilir) |
| Hedef repo | **Önceden oluşturulmuş** public veya private repository |

> Windows notu: bu sistemde `npx` execution policy ile engelli olabilir;
> komutları `cmd /c "npm ..."` ile çalıştırmak yeterlidir. `npm` ve
> `node` doğrudan çalışır.

## 1. Kaynak kodu alın

```bash
git clone https://github.com/codemircan/kick-chatlog-archive.git
cd kick-chatlog-archive
npm install
```

## 2. GitHub Personal Access Token (PAT) oluşturun

**Önerilen — ince ayarlı (fine-grained) token** (en az yetki ilkesi):

1. GitHub → **Settings → Developer settings → Personal access tokens →
   Tokens (classic)** yerine *Fine-grained tokens*
2. **Generate new token** → hedef repo'yu seçin (Repository access: Only
   select repositories → bu repo)
3. Permissions → Repository permissions → **Contents: Read and write**
4. Süre seçin (ör. 90 gün) — *süre dolunca push'lar 401 verir*
5. Oluşturulan `github_pat_...` değerini kopyalayın

**Alternatif — classic token:** *Generate new token (classic)* → scope
olarak yalnızca **`repo`** işaretleyin → `ghp_...` değeri.

> Her iki tür de çalışır; ince ayarlı token yalnızca bu repoya yazma
> yetkisi verdiği için önerilir.

## 3. Hedef repository'yi hazırlayın

Uygulama **mevcut** bir repo'ya push eder (yoksa 404 verir):

- Yeni repo oluşturun (ör. `chatlogs`), **private** olması önerilir
- Repo adını ve sahibini not edin

## 4. `.env` dosyasını oluşturun

```bash
# Linux/macOS
cp .env.example .env
# Windows
copy .env.example .env
```

Ardından düzenleyin:

```env
GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx   # 2. adımdaki token
GITHUB_REPO_OWNER=your-username         # repo sahibi
GITHUB_REPO_NAME=chatlogs               # repo adı
PUSH_INTERVAL_MINUTES=15                # 1-59 (isteğe bağlı)
```

Zorunlu alanlar: `GITHUB_TOKEN`, `GITHUB_REPO_OWNER`, `GITHUB_REPO_NAME`.
Eksikse uygulama başlangıçta açıklayıcı hata ile çıkar:

```
❌ Başlatma hatası: Eksik yapılandırma alanları: GITHUB_TOKEN, ...
```

> `PUSH_INTERVAL_MINUTES` **1–59** arası tam sayı olmalıdır (60 ve
> üzeri başlangıçta hata verir).

## 5. İzlenecek streamerları seçin

`config/streamers.json`:

```json
{
  "streamers": [
    "rraene",
    "eray",
    "jahrein"
  ]
}
```

- Kick kullanıcı adları (küçük harf), virgülle ayırın
- Her kanal için açılışta ayrı bir realtime bağlantısı kurulur
- Seçim önerisi: yayın yapan, ~10.000+ takipçili kanallar
  (`MIN_FOLLOWERS` bu kriter için referans değerdir)

## 6. Doğrulayın ve çalıştırın

```bash
npm test     # 141 test — ağ gerektirmez, her şey yerel
npm start
```

Beklenen açılış logları:

```
✅ Config yüklendi:
   Repo: your-username/chatlogs
   Streamerlar: rraene, eray, jahrein
   Push aralığı: 15 dk (*/15 * * * *)
   Staging: .../chatlogs

🔌 Kick'e bağlanılıyor (3 kanal)...
📤 İlk push: 2026-12-03T12:00:00.000Z

✅ Bağlandı: rraene (chatrooms.111.v2)
📥 Abone olundu: rraene
[rraene] kullanıcı: mesaj...
...
3 kanal dinleniyor. Durdurmak için Ctrl+C veya "q"+Enter
```

## 7. İlk push'u bekleyin

- Push'lar **çeyrek saat sınırlarında** çalışır (`:00`, `:15`, `:30`,
  `:45`) — ilk push açılıştan itibaren en fazla 15 dakika sürer
- GitHub'da `chatlogs/<kanal>/<yıl>/<ay>/<gün>/messages.json` görünürse
  akış çalışıyor demektir
- İlerlemeyi konsol loglarından izleyin: `📤 Push: chatlogs/...`

## Kapatma

| Yol | Nasıl |
|---|---|
| Terminal | `Ctrl+C` |
| Pratik | `q` + `Enter` |
| Uzaktan | `kill <pid>` (SIGTERM) |

Kapanış sırasında: zamanlayıcı durdurulur → devam eden push tamamlanır →
kalan mesajlar diske yazılır → bağlantılar kapatılır. Mesaj kaybı olmaz.

## Sürekli çalıştırma (opsiyonel)

Uygulama kendi başına arka plan servisi değildir; süreç öldüğünde
manuel yeniden başlatma gerekir:

- **Windows:** `npm run dev` ile terminal açık tutulur ya da
  *Task Scheduler* ile `node src/index.js` periyodik başlatılabilir
- **Linux:** `pm2 start "npm start" --name kick-chatlog` veya systemd
  unit (`Restart=on-failure`)

> Kesinti sırasında kaçan mesajlar için: uygulama her açılışta
> `chatlogs/` içindeki **bekleyen** (push edilmemiş) dosyaları bir
> sonraki cron turunda GitHub'a iter — yerel staging veri güvencesidir.

## Sonraki adımlar

- Sorunlar: [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
- Test kanıtları: [LIVE-TEST-REPORT.md](LIVE-TEST-REPORT.md)
- Fazlı gelişim planı: [PHASES.md](PHASES.md)
