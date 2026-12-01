// Promptloom'un yerel bağlantı sayfasında çalışır (http://127.0.0.1:<port>/bagla/<kod>).
// Sayfaya eklentinin kurulu olduğunu bildirir ve "Bu profili bağla" düğmesini çalıştırır.
(() => {
  const root = document.querySelector('[data-promptloom-pair]');
  if (!root) return;
  document.documentElement.dataset.extension = 'ready';
  const btn = document.getElementById('pair');
  const msg = document.getElementById('pair-msg');
  const set = (state, text) => {
    document.documentElement.dataset.state = state;
    if (msg) msg.textContent = text;
  };
  const go = () => {
    if (btn) btn.disabled = true;
    set('pairing', 'Bağlanıyor…');
    chrome.runtime.sendMessage({ type: 'pair', server: location.origin, code: root.dataset.code }, (res) => {
      if (chrome.runtime.lastError || !res) { set('error', 'Eklentiye ulaşılamadı. Sayfayı yenileyip tekrar dene.'); if (btn) btn.disabled = false; return; }
      if (!res.ok) { set('error', res.error || 'Bağlanamadı.'); if (btn) btn.disabled = false; return; }
      set('done', res.email ? `Bağlandı: ${res.email}. Bu sekmeyi kapatabilirsin.` : 'Bağlandı. Bu sekmeyi kapatabilirsin.');
    });
  };
  if (btn) btn.addEventListener('click', go);
})();
