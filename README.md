# Promptloom

Claude artifact'lerindeki görsel promptlarını **kendi ChatGPT hesabında** üretip doğru dosya adıyla klasöre indiren masaüstü uygulaması. Windows, macOS ve Linux'ta çalışır.

Token ya da API anahtarı yok. ChatGPT ve Claude hesapların **kendi Chrome profillerinde** kalır; farklı hesaplar farklı profillerde olabilir. Uygulama her hesap için bir link verir, linki hangi profile yapıştırırsan o hesap bağlanır.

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

## Bağlama (bir kez)

1. **Eklentiyi kur.** Uygulama ilk açılışta eklentiyi ana klasöründe `Promptloom Eklentisi` adlı klasöre koyar. Chrome'da `chrome://extensions` → sağ üstte **Geliştirici modu** → **Paketlenmemiş öğe yükle** → o klasörü seç. ChatGPT'nin ve Claude'un açık olduğu her Chrome profilinde bir kez yapılır. Edge ve Brave'de de çalışır.
2. **ChatGPT'yi bağla.** Uygulamadaki ChatGPT linkini kopyala, ChatGPT'nin açık olduğu Chrome profilinde yeni sekmeye yapıştır, **Bu profili bağla**'ya bas.
3. **Claude'u bağla.** Aynısını Claude linkiyle, Claude'un açık olduğu profilde yap.

Sonra artifact bağlantısını yapıştır ve **Üretimi başlat**'a bas. Görseller `Resimler/Promptloom` klasörüne iner.

## Ne yapar

1. **Artifact'i okur.** Artifact, Claude'un bağlı olduğu profilde açılır; içindeki prompt listesi (ör. `prompts.json`) dosya adı, oran ve şeffaf arka plan bilgisiyle çıkarılır. Liste tanınmayan bir biçimdeyse metin Claude Code'a verilip ayrıştırılır.
2. **Dinler.** Dinleme açıksa artifact düzenli aralıkla yeniden okunur; yeni promptlar kendiliğinden sıraya girer. Klasörde zaten olan görseller "Hazır" sayılır, böylece "84 görselden 12'si üretildi" doğru görünür.
3. **Üretir.** Eklenti, ChatGPT profilinin ayrı bir penceresinde yeni sohbet açar, promptu yapıştırır, görsel bitince indirir. Kendi sekmelerine dokunulmaz.
4. **Kalite kontrolü yapar.** Görsel çamur gibi/bulanık ya da düşük çözünürlüklü çıkarsa **yeni bir ChatGPT sohbetinde** yeniden üretilir; en keskini saklanır. Ölçü göreli olduğu için sade bir logo ya da sisli bir manzara yanlışlıkla "bulanık" sayılmaz (55 gerçek ChatGPT görselinde sıfır yanlış alarm).
5. **Kaydeder.** Dosya artifact'teki adla yazılır (`hero-sky-dawn.jpg`); istenirse hedef orana kırpılır, `.jpg` ise JPEG'e çevrilir, şeffaf olanlar PNG kalır.

## Ortak çalışma: farklı Claude'lar, tek ChatGPT, ortak ekran

ChatGPT'nin olduğu bilgisayar **Ev sahibi** olur ve tek kullanımlık bir kod gösterir. Ortak, adresi ve kodu girip **Katılır**. Sonra herkes aynı **ortak ekranı** canlı görür: kim bağlı, hangi listeler var, şu an hangi görsel üretiliyor, biten görseller düştükçe küçük resimleriyle. Her ortağın artifact'i kendi Claude hesabıyla okunur, ev sahibinin ChatGPT'sinde sırayla üretilir, görseller sahibinin klasörüne iner.

Aynı bilgisayarda iki Claude hesabı da olur: Hesaplar'dan ikinci bir Claude ekleyip linkini diğer hesabın Chrome profiline yapıştır.

Bağlantı yerel ağda düz HTTP'dir. Farklı ağlardaysanız Tailscale gibi bir özel ağ kullanın.

## Claude Code ile

**Hesaplar → Claude Code'a bağla** düğmesinden sonra Claude Code'a şunu demen yeter:

> https://claude.ai/artifact/… şu artifact'teki görselleri Promptloom'a gönder

Claude Code artifact'i kendi aracıyla okur ve uygulamanın yerel MCP sunucusuna (`promptloom_enqueue_prompts`, `promptloom_watch_artifact`, `promptloom_status` …) gönderir.

## Güvenlik

- Parola, çerez ya da oturum anahtarı uygulamaya gelmez; eklenti işleri profilin kendi oturumuyla yapar ve yalnızca sonucu (prompt listesi, görsel) gönderir.
- Bağlantı sunucusu yalnızca `127.0.0.1`'i dinler ve yalnızca eklentiden gelen istekleri kabul eder. Linkler tek kullanımlıktır; **Başka profile taşı** eski bağlantıyı iptal eder.
- Eklenti her siteye erişim izni ister, çünkü Claude artifact'leri farklı bir alan adındaki çerçevede açılır. Yalnızca kendi açtığı çalışma penceresindeki sekmelerde iş yapar.

## Bilinmesi gerekenler

- ChatGPT arayüzü değiştikçe seçiciler bozulabilir (`extension/sw.js`). Bozulursa PR çok değerli.
- Görsel sınırları hesabına bağlıdır; sınıra gelinince sıra kendini duraklatır ve süre dolunca devam eder.
- Bir hizmetin web arayüzünü otomatikleştirmek o hizmetin kullanım koşullarıyla çelişebilir. Kendi hesabınla, kendi sorumluluğunda kullan. Bu proje Anthropic ya da OpenAI ile bağlantılı değildir.

## Geliştirme

```sh
git clone https://github.com/GRJY/promptloom
cd promptloom
npm install
npm start      # uygulama
npm test       # birim + uçtan uca (köprü, ortak çalışma) testleri
npm run dist   # bu işletim sistemi için paket
```

| Klasör / dosya | Görev |
| --- | --- |
| `extension/` | Chrome eklentisi: eşleşme, çalışma penceresi, ChatGPT'ye yapıştırma, artifact okuma |
| `src/main/bridge.js` | Hesaplar, bağlantı linkleri, eklentiyle WebSocket |
| `src/main/queue.js` | Sıra, işçi, kalite kontrolü, kaydetme |
| `src/main/quality.js` | Bulanıklık/çamur ölçümü |
| `src/main/sources.js` · `artifact.js` · `normalize.js` | Kaynaklar, dinleyici, prompt listesi |
| `src/main/collab.js` | Ev sahibi / katılan, canlı ortak ekran |
| `src/main/mcp.js` | Claude Code için MCP sunucusu |
| `src/main/updates.js` | Yeni sürüm bildirimi |

Lisans: MIT

---

## English

Promptloom is a desktop app (Windows, macOS, Linux) that takes the image prompts in a Claude artifact, generates them in **your own ChatGPT account** and saves each image under the file name the artifact asks for. No API keys: your ChatGPT and Claude accounts stay in their own Chrome profiles (they can be different accounts in different profiles). The app gives you a link per account; paste it into the profile you want to connect.

**Download:** [Mac (Apple Silicon)](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-arm64.dmg) · [Mac (Intel)](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-mac-x64.dmg) · [Windows](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-win-x64.exe) · [Linux AppImage](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-x86_64.AppImage) · [Linux deb](https://github.com/GRJY/promptloom/releases/latest/download/Promptloom-linux-amd64.deb). Unsigned builds: on macOS use *System Settings → Privacy & Security → Open Anyway*; on Windows *More info → Run anyway*.

**Setup (once):** load the `Promptloom Eklentisi` folder from your home directory as an unpacked extension (`chrome://extensions` → Developer mode → Load unpacked) in each Chrome profile you use, then paste the ChatGPT link into the ChatGPT profile and the Claude link into the Claude profile and press **Connect this profile**.

Features: artifact reading and listening, generation in a fresh ChatGPT chat, muddy/blurry results regenerated in a new chat, center-crop and JPEG/PNG output, a local MCP bridge for Claude Code, and live collaboration: several Claude accounts feed one ChatGPT and everyone sees the same shared board as images arrive. Automating a web UI may conflict with a provider's terms; use it with your own account at your own risk. Not affiliated with Anthropic or OpenAI.
