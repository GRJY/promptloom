# Promptloom

Claude artifact'lerindeki görsel promptlarını **kendi ChatGPT hesabında** üretip doğru dosya adıyla klasöre indiren masaüstü uygulaması. Windows, macOS ve Linux'ta çalışır.

Token, API anahtarı, eklenti ya da Chrome yok. **ChatGPT'ye bağlan** ve **Claude'a bağlan** düğmelerine basınca uygulamanın içinde birer pencere açılır; istediğin hesaplarla (farklı olabilirler) bir kez giriş yaparsın, gerisi kendiliğinden yürür.

![Kurulum ekranı](docs/screenshots/setup.png)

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

Yeni sürüm çıkınca uygulamanın sol altında haber verilir.

## Kullanım

1. **ChatGPT'ye bağlan**'a bas, açılan pencerede ChatGPT'ye gir. Pencere kendiliğinden kapanır.
2. **Claude'a bağlan**'a bas, Claude'a gir (farklı bir hesap olabilir).
3. Artifact bağlantısını yapıştır. Promptlar sıraya girer ve üretim kendiliğinden başlar; görseller tek tek üretilip `Resimler/Promptloom` klasörüne iner.

Google ile giriş gömülü pencerede takılırsa e-posta ile girişi seç.

## Ne yapar

1. **Artifact'i okur.** Artifact, Claude'un bağlı olduğu profilde açılır; içindeki prompt listesi (ör. `prompts.json`) dosya adı, oran ve şeffaf arka plan bilgisiyle çıkarılır. Liste tanınmayan bir biçimdeyse metin Claude Code'a verilip ayrıştırılır.
2. **Dinler.** Dinleme açıksa artifact düzenli aralıkla yeniden okunur; yeni promptlar kendiliğinden sıraya girer. Klasörde zaten olan görseller "Hazır" sayılır, böylece "84 görselden 12'si üretildi" doğru görünür.
3. **Üretir.** Uygulamanın içindeki görünmez bir pencerede yeni ChatGPT sohbeti açar, promptu yapıştırır, görsel bitince indirir. Görseller **tek tek** üretilir: biri bitip kaydedilmeden sıradaki başlamaz. İstersen "Pencereyi göster" ile izleyebilirsin.
4. **Kalite kontrolü yapar.** Görsel çamur gibi/bulanık ya da düşük çözünürlüklü çıkarsa **yeni bir ChatGPT sohbetinde** yeniden üretilir; en keskini saklanır. Ölçü göreli olduğu için sade bir logo ya da sisli bir manzara yanlışlıkla "bulanık" sayılmaz (55 gerçek ChatGPT görselinde sıfır yanlış alarm).
5. **Birebir kaydeder.** Görsel ChatGPT'den geldiği gibi, bayt bayt kaydedilir: yeniden sıkıştırma ya da boyutlandırma yok. Dosya artifact'teki adla yazılır, uzantı gerçek dosya türüne göre seçilir. İstersen orana kırpılmış ayrı bir kopya da `kirpilmis/` klasörüne konur.

## Ortak çalışma: farklı Claude'lar, tek ChatGPT, ortak ekran

ChatGPT'nin olduğu bilgisayar **Ev sahibi** olur ve tek kullanımlık bir kod gösterir. Ortak, adresi ve kodu girip **Katılır**. Sonra herkes aynı **ortak ekranı** canlı görür: kim bağlı, hangi listeler var, şu an hangi görsel üretiliyor, biten görseller düştükçe küçük resimleriyle. Her ortağın artifact'i kendi Claude hesabıyla okunur, ev sahibinin ChatGPT'sinde sırayla üretilir, görseller sahibinin klasörüne iner.

Aynı bilgisayarda iki Claude hesabı da olur: Hesaplar'dan ikinci bir Claude ekleyip diğer hesapla giriş yap.

Bağlantı yerel ağda düz HTTP'dir. Farklı ağlardaysanız Tailscale gibi bir özel ağ kullanın.

## Claude Code ile

**Hesaplar → Claude Code'a bağla** düğmesinden sonra Claude Code'a şunu demen yeter:

> https://claude.ai/artifact/… şu artifact'teki görselleri Promptloom'a gönder

Claude Code artifact'i kendi aracıyla okur ve uygulamanın yerel MCP sunucusuna (`promptloom_enqueue_prompts`, `promptloom_watch_artifact`, `promptloom_status` …) gönderir.

## Güvenlik

- Giriş, hizmetin kendi sayfasında yapılır; parolan uygulamaya gelmez. Her hesap uygulamanın içinde ayrı, yalıtılmış bir oturumda durur. **Hesabı değiştir** o oturumu siler.
- Uygulama yalnızca sonucu (prompt listesi, görsel) işler; oturum bilgileri hiçbir yere gönderilmez.

## Bilinmesi gerekenler

- ChatGPT arayüzü değiştikçe seçiciler bozulabilir (`src/main/pagefns.js`). Bozulursa PR çok değerli.
- Görsel sınırları hesabına bağlıdır; sınıra gelinince sıra kendini duraklatır ve süre dolunca devam eder.
- Bir hizmetin web arayüzünü otomatikleştirmek o hizmetin kullanım koşullarıyla çelişebilir. Kendi hesabınla, kendi sorumluluğunda kullan. Bu proje Anthropic ya da OpenAI ile bağlantılı değildir.

## Geliştirme

```sh
git clone https://github.com/GRJY/promptloom
cd promptloom
npm install
npm start      # uygulama
npm test       # birim + uçtan uca (ortak çalışma) testleri
npm run dist   # bu işletim sistemi için paket
```

| Klasör / dosya | Görev |
| --- | --- |
| `src/main/engine.js` | Hesaplar, uygulama içi giriş ve çalışma pencereleri, üretim, artifact okuma |
| `src/main/pagefns.js` | ChatGPT/Claude sayfasının içinde çalışan işlevler (yapıştır, bekle, indir) |
| `src/main/queue.js` | Sıra, işçi, kalite kontrolü, kaydetme |
| `src/main/quality.js` | Bulanıklık/çamur ölçümü |
| `src/main/sources.js` · `artifact.js` · `normalize.js` | Kaynaklar, dinleyici, prompt listesi |
| `src/main/collab.js` | Ev sahibi / katılan, canlı ortak ekran |
| `src/main/mcp.js` | Claude Code için MCP sunucusu |
| `src/main/updates.js` | Yeni sürüm bildirimi |

Lisans: MIT

---

## English

Promptloom is a desktop app (Windows, macOS, Linux) that takes the image prompts in a Claude artifact, generates them in **your own ChatGPT account** and saves each image byte for byte under the file name the artifact asks for. No API keys, no extension, no Chrome: press **Connect ChatGPT** and **Connect Claude**, sign in once in the window that opens (they can be different accounts), and it runs on its own, one image at a time.

**Download:** [Mac (Apple Silicon)](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-arm64.dmg) · [Mac (Intel)](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-x64.dmg) · [Windows](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-win-x64.exe) · [Linux AppImage](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-x86_64.AppImage) · [Linux deb](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-amd64.deb). Unsigned builds: on macOS use *System Settings → Privacy & Security → Open Anyway*; on Windows *More info → Run anyway*.

Features: artifact reading and listening, strictly sequential generation in a fresh ChatGPT chat, byte-exact saving, muddy/blurry results regenerated in a new chat, center-crop and JPEG/PNG output, a local MCP bridge for Claude Code, and live collaboration: several Claude accounts feed one ChatGPT and everyone sees the same shared board as images arrive. Automating a web UI may conflict with a provider's terms; use it with your own account at your own risk. Not affiliated with Anthropic or OpenAI.
