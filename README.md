# Promptloom

Claude artifact'lerindeki görsel promptlarını **kendi ChatGPT hesabında** üretip doğru dosya adıyla klasöre indiren masaüstü uygulaması. Windows, macOS ve Linux'ta çalışır.

API anahtarı ya da token yok: Claude ve ChatGPT hesaplarını kendi tarayıcı pencerelerinde, her zamanki giriş yönteminle bağlarsın; aboneliklerin kullanılır.

![Kaynaklar](docs/screenshots/sources.png)

*[English below](#english)*

## İndir

| Bilgisayarın | İndir |
| --- | --- |
| Mac (M1, M2, M3, M4) | [Promptloom-mac-arm64.dmg](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-arm64.dmg) |
| Mac (Intel) | [Promptloom-mac-x64.dmg](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-x64.dmg) |
| Windows | [Promptloom-win-x64.exe](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-win-x64.exe) |
| Linux | [AppImage](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-x86_64.AppImage) · [deb](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-amd64.deb) |

**Kurulum**

- **Mac:** `.dmg`'yi aç, Promptloom'u Uygulamalar klasörüne sürükle. İlk açılışta "açılamıyor" derse: *Sistem Ayarları → Gizlilik ve Güvenlik → Yine de Aç*.
- **Windows:** `.exe`'yi çalıştır. "Windows bilgisayarınızı korudu" çıkarsa: *Ek bilgi → Yine de çalıştır*.
- **Linux:** AppImage'a sağ tıkla → *Çalıştırılabilir yap* → aç. Ya da: `sudo apt install ./Promptloom-linux-amd64.deb`

Bilgisayarında **Chrome, Edge ya da Brave** olması yeterli.

**Kullanım:** Claude'u bağla → ChatGPT'yi bağla → artifact bağlantısını yapıştır → **Başlat**. Görseller `Resimler/Promptloom` klasörüne iner.

## Ne yapar

1. **Artifact'i okur.** `https://claude.ai/artifact/…` bağlantısını yapıştırırsın. Uygulama artifact'i bağlı Claude oturumunla açar, içindeki prompt listesini (ör. `prompts.json`) bulur; dosya adı, oran, şeffaf arka plan gibi alanları çıkarır. Liste tanınmayan bir biçimdeyse sayfa metnini Claude Code'a verip yapılandırılmış listeye çevirir.
2. **Dinler.** Dinleme açıksa artifact belirli aralıkla yeniden okunur; yeni eklenen promptlar kendiliğinden kuyruğa düşer, promptu değişenler işaretlenir. Klasörde zaten olan görseller "Hazır" sayılır, böylece "84 görselden 12'si üretildi" gibi ilerleme doğru görünür.
3. **Üretir.** Her prompt için ChatGPT'de yeni bir sohbet açılır, prompt yazılır (oran ve şeffaflık bilgisi eklenir), görsel bitince oturumun içinden indirilir.
4. **Kalite kontrolü yapar.** Görsel çamur gibi/bulanık ya da düşük çözünürlüklü çıkarsa **yeni bir ChatGPT sohbeti açılıp** yeniden üretilir; denemelerin en keskini saklanır. Ölçü göreli olduğu için sade bir logo ya da sisli bir manzara yanlışlıkla "bulanık" sayılmaz (55 gerçek ChatGPT görselinde sıfır yanlış alarm, ağır bulanıklaştırılmış kopyaların 54'ü yakalandı).
5. **Kaydeder.** Dosya artifact'teki adla yazılır (`hero-sky-dawn.jpg`). İstenirse hedef orana (16:9, 4:5…) ortadan kırpılır, `.jpg` isteniyorsa JPEG'e çevrilir, şeffaf olanlar PNG kalır.

![Kuyruk](docs/screenshots/queue.png)

## Claude Code ile eşitleme

Uygulama açıkken `127.0.0.1` üzerinde küçük bir MCP sunucusu çalışır. **Hesaplar → Claude Code'a bağla** düğmesi bunu Claude Code yapılandırmana ekler (ya da **Komutu kopyala** ile kendin eklersin). Sonra Claude Code'a şunu demen yeterli:

> https://claude.ai/artifact/… şu artifact'teki görselleri Promptloom'a gönder

Claude Code artifact'i kendi Artifact aracıyla okur ve `promptloom_enqueue_prompts` ile kuyruğa ekler. Diğer araçlar: `promptloom_watch_artifact`, `promptloom_status`, `promptloom_list_jobs`, `promptloom_requeue`, `promptloom_worker`.

Sunucu yalnızca yerel bağlantı kabul eder, uygulamanın ürettiği anahtarı ister ve tarayıcı kaynaklı istekleri reddeder.

## Ortak çalışma: iki Claude, tek ChatGPT

![Ortak çalışma](docs/screenshots/collab.png)

- **Aynı bilgisayarda:** Hesaplar'a birden fazla Claude hesabı ekle. Her biri kendi tarayıcı profilinde ve kendi `CLAUDE_CONFIG_DIR`'inde durur; kaynak eklerken hangi hesapla okunacağını seçersin. Hepsi tek ChatGPT kuyruğunu besler.
- **Farklı bilgisayarlarda:** ChatGPT hesabının olduğu makine **Ev sahibi** olur ve bir eşleşme kodu gösterir. Ortak, adresi ve kodu girip **Katılır**. Ortağın artifact'leri kendi Claude hesabıyla okunur, ev sahibinin ChatGPT'sinde sırayla üretilir, biten görseller ortağın kendi klasörüne iner. Kodlar tek kullanımlıktır; ev sahibi bir ortağı istediği an çıkarabilir.

Bağlantı yerel ağda düz HTTP'dir. Farklı ağlardaysanız Tailscale gibi bir özel ağ kullanın; portu internete açmayın.

## Gerekenler

- **Chrome, Edge, Brave ya da Chromium.** Hesap pencereleri bunlardan biriyle, uygulamaya özel ayrı profillerde açılır; kendi tarayıcı profilin etkilenmez.
- İsteğe bağlı: **[Claude Code](https://claude.com/claude-code)**. Yalnızca Claude Code eşitlemesi ve tanınmayan biçimdeki artifact'leri ayrıştırmak için.

Paketler imzasızdır; ilk açılıştaki uyarı bu yüzden çıkar (yukarıdaki *Kurulum* adımları).

### Kaynaktan çalıştırma

```sh
git clone https://github.com/GRJY/promptloom
cd promptloom
npm install
npm start
```

`npm test` birim ve uçtan uca (ortak çalışma) testlerini çalıştırır. `npm run dist` bulunduğun işletim sistemi için paket üretir.

## Nasıl çalışır

```
claude.ai artifact ──(Claude oturumu, Chrome profili)──▶ prompt listesi ──▶ kuyruk
Claude Code ──(MCP, 127.0.0.1)──────────────────────────────────────────▶ kuyruk
ortak (Claude) ──(LAN, eşleşme kodu)────────────────────────────────────▶ kuyruk
kuyruk ──▶ ChatGPT (yeni sohbet) ──▶ kalite kontrol ──▶ kırp / dönüştür ──▶ klasör
                      ▲                    │ bulanık
                      └────── yeni sohbet ◀┘
```

| Dosya | Görev |
| --- | --- |
| `src/main/browser.js` | Her hesap için ayrı Chrome profili (puppeteer-core) |
| `src/main/accounts.js` | Hesap bağlama, oturum durumunu sayfadan okuma |
| `src/main/artifact.js` | Artifact çerçevesinden JSON/metin toplama |
| `src/main/normalize.js` | Farklı prompt listelerini tek biçime çevirme |
| `src/main/chatgpt.js` | Prompt yazma, bekleme, indirme, sınır tespiti |
| `src/main/quality.js` | Bulanıklık/çamur ölçümü |
| `src/main/queue.js` | Kuyruk, işçi, kaydetme |
| `src/main/sources.js` | Kaynaklar ve dinleyici |
| `src/main/mcp.js` | Claude Code için MCP sunucusu |
| `src/main/collab.js` | Ev sahibi / katılan |
| `src/main/claudeCode.js` | `claude` CLI: giriş durumu, giriş, ayrıştırma, MCP kaydı |

Uygulama parolaları, çerezleri ya da oturum anahtarlarını okumaz veya bir yere göndermez; oturumlar yalnızca kendi tarayıcı profillerinde durur (`<userData>/profiles`).

## Bilinmesi gerekenler

- ChatGPT web arayüzü değiştikçe seçiciler bozulabilir. Bozulursa `src/main/chatgpt.js` içindeki seçicileri güncelleyen bir PR çok değerli.
- Görsel sınırları hesabına bağlıdır. Sınıra gelinince kuyruk kendini duraklatır ve ChatGPT'nin verdiği süreden sonra devam eder.
- Bir hizmetin web arayüzünü otomatikleştirmek o hizmetin kullanım koşullarıyla çelişebilir. Kendi hesabınla, kendi sorumluluğunda kullan. Bu proje Anthropic ya da OpenAI ile bağlantılı değildir.
- Google ile giriş bazı durumlarda ek doğrulama isteyebilir; sorun olursa e-posta ile girişi dene.

## Lisans

MIT

---

## English

Promptloom is a desktop app (Windows, macOS, Linux) that takes the image prompts in a Claude artifact, generates them in **your own ChatGPT account** and saves each image to a folder under the file name the artifact asks for. No API keys: you sign in to Claude and ChatGPT in their own browser windows and your subscriptions are used.

- **Reads artifacts** with your Claude session and finds the prompt list (falls back to Claude Code to parse unusual formats).
- **Listens** for new prompts and queues them automatically; files already in the folder count as done.
- **Generates** each image in a fresh ChatGPT chat and downloads it from inside the session.
- **Checks quality**: muddy, blurry or low-resolution results are regenerated in a new ChatGPT chat; the sharpest attempt is kept.
- **Saves** with the right name, optional center-crop to the requested ratio, JPEG/PNG conversion.
- **Claude Code bridge**: a local MCP server (`promptloom_enqueue_prompts`, `promptloom_watch_artifact`, …). Say "send the images in this artifact to Promptloom" in Claude Code.
- **Collaboration**: several Claude accounts feed one ChatGPT queue, on one machine or across machines on a LAN with single-use pairing codes.

**Download:** [Mac (Apple Silicon)](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-arm64.dmg) · [Mac (Intel)](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-x64.dmg) · [Windows](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-win-x64.exe) · [Linux AppImage](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-x86_64.AppImage) · [Linux deb](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-amd64.deb). Unsigned builds: on macOS use *System Settings → Privacy & Security → Open Anyway*; on Windows *More info → Run anyway*.

Requires Chrome, Edge, Brave or Chromium. Claude Code is optional. Builds are unsigned. Automating a web UI may conflict with a provider's terms; use it with your own account at your own risk. Not affiliated with Anthropic or OpenAI.
