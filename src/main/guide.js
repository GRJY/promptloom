'use strict';
// "Apple Events'ten JavaScript'e izin ver" ayarının yerini gösteren çizim.
// macOS'un koyu menüsünü taklit eden saf HTML/CSS; bağlantı sayfasında
// doğrudan, uygulamada ve README'de PNG olarak (scripts/render-guide.js) kullanılır.

function menuGuideHtml() {
  return `
<figure class="mg" aria-label="Chrome menüsü: Görünüm, Geliştirici, Apple Events'ten JavaScript'e izin ver">
  <style>
    .mg { margin: 0; font: 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #f2f2f2; -webkit-font-smoothing: antialiased; }
    .mg-stage { position: relative; width: 760px; height: 330px; background: linear-gradient(#3a4b5c, #2a3542); border-radius: 12px; overflow: hidden; }
    .mg-bar { display: flex; align-items: center; gap: 2px; height: 28px; padding: 0 10px; background: rgba(30,30,30,.82); border-bottom: 1px solid rgba(255,255,255,.08); }
    .mg-bar span { padding: 3px 8px; border-radius: 5px; color: #eaeaea; white-space: nowrap; }
    .mg-bar .apple { font-size: 15px; padding: 0 8px 0 2px; }
    .mg-bar b { font-weight: 700; }
    .mg-bar .on { background: #0a64d8; color: #fff; }
    .mg-menu { position: absolute; background: rgba(40,40,40,.96); border: 1px solid rgba(255,255,255,.12); border-radius: 8px; padding: 5px; box-shadow: 0 12px 32px rgba(0,0,0,.45); }
    .mg-menu div { display: flex; justify-content: space-between; gap: 28px; padding: 4px 9px; border-radius: 4px; white-space: nowrap; color: #e6e6e6; }
    .mg-menu .dim { color: #8d8d8d; }
    .mg-menu .sep { height: 1px; padding: 0; margin: 5px 6px; background: rgba(255,255,255,.12); }
    .mg-menu .hover { background: rgba(255,255,255,.16); }
    .mg-menu .pick { background: #0a64d8; color: #fff; font-weight: 600; }
    .mg-menu kbd { font: inherit; color: #9a9a9a; }
    .mg-menu .pick kbd { color: #dbe8ff; }
    .mg-n { position: absolute; width: 24px; height: 24px; border-radius: 50%; background: #3ecf8e; color: #08261a; font: 700 13px/24px -apple-system, system-ui, sans-serif; text-align: center; box-shadow: 0 0 0 3px rgba(62,207,142,.3); }
    .mg-tip { position: absolute; background: #3ecf8e; color: #08261a; font-weight: 700; padding: 6px 10px; border-radius: 6px; white-space: nowrap; }
    .mg-tip::before { content: ""; position: absolute; left: -6px; top: 50%; margin-top: -6px; border: 6px solid transparent; border-left: 0; border-right-color: #3ecf8e; }
    .mg figcaption { margin-top: 10px; font-size: 13px; color: inherit; opacity: .75; }
  </style>
  <div class="mg-stage">
    <div class="mg-bar">
      <span class="apple"></span><span><b>Chrome</b></span><span>Dosya</span><span style="margin-right:30px">Düzen</span><span class="on">Görünüm</span><span>Geçmiş</span><span>Yer İşaretleri</span><span>Profiller</span><span>Sekme</span>
    </div>
    <span class="mg-n" style="left:205px;top:2px">1</span>
    <div class="mg-menu" style="left:224px;top:30px;width:236px">
      <div class="dim">Yer İşaretleri Çubuğunu Göster</div>
      <div class="dim">Tam Ekran</div>
      <div class="sep"></div>
      <div class="dim">Gerçek Boyut</div>
      <div class="dim">Yakınlaştır</div>
      <div class="dim">Uzaklaştır</div>
      <div class="sep"></div>
      <div class="dim">Kodlama</div>
      <div class="hover"><span>Geliştirici</span><kbd>▶</kbd></div>
    </div>
    <span class="mg-n" style="left:192px;top:200px">2</span>
    <div class="mg-menu" style="left:462px;top:196px">
      <div class="dim"><span>Kaynağı Görüntüle</span></div>
      <div class="dim"><span>Geliştirici Araçları</span></div>
      <div class="dim"><span>JavaScript Konsolu</span></div>
      <div class="sep"></div>
      <div class="pick"><span>Apple Events’ten JavaScript’e izin ver</span></div>
    </div>
    <span class="mg-n" style="left:430px;top:282px">3</span>
  </div>
  <figcaption>1 Görünüm’e tıkla · 2 Geliştirici’nin üzerine gel · 3 en alttaki “Apple Events’ten JavaScript’e izin ver”e tıkla</figcaption>
</figure>`;
}

module.exports = { menuGuideHtml };
