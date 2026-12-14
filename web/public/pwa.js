/* Service worker, install bar, backup reminder. */
(() => {
  if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  let deferred = null; let bar = null;
  const hide = () => { if (bar) { bar.remove(); bar = null; } };
  /* the login screen shows its own تثبيت pill only when a real install prompt is available */
  window.ibInstall = {
    canInstall: () => !!deferred,
    installed: () => !!standalone(),
    /* returns 'accepted', 'dismissed', or null when there was no real prompt to show */
    prompt: async () => {
      if (!deferred) return null;
      const e = deferred;
      deferred = null;
      try { e.prompt(); } catch (err) { return null; }
      let outcome = null;
      try { outcome = (await e.userChoice).outcome; } catch (err) { outcome = null; }
      hide();
      return outcome || 'dismissed';
    },
  };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); deferred = e;
    if (standalone() || sessionStorage.getItem('ib_dismissed')) return;
    bar = document.createElement('div'); bar.className = 'install-bar';
    bar.innerHTML = '<span>ثبّت البرنامج على الجهاز عشان يفتح زي أي تطبيق ويشتغل من غير إنترنت</span><button class="ib-go">تثبيت</button><button class="ib-x">مش دلوقتي</button>';
    bar.querySelector('.ib-go').onclick = async () => { deferred.prompt(); await deferred.userChoice; deferred = null; hide(); };
    bar.querySelector('.ib-x').onclick = () => { sessionStorage.setItem('ib_dismissed', '1'); hide(); };
    document.body.appendChild(bar);
  });
  window.addEventListener('appinstalled', hide);
  // backup reminder: no backup in the last 7 days
  setTimeout(() => {
    const last = localStorage.getItem('last_backup_at');
    const old = !last || Date.now() - new Date(last).getTime() > 7 * 864e5;
    if (!old || !window.webBackup || sessionStorage.getItem('bk_dismissed')) return;
    const b = document.createElement('div'); b.className = 'backup-banner';
    b.innerHTML = '<span>البيانات على الجهاز ده بس. لسه ما خدتش نسخة احتياطية الأسبوع ده.</span><button>تنزيل نسخة دلوقتي</button>';
    b.querySelector('button').onclick = async () => { await window.webBackup.export(); b.remove(); };
    document.body.insertBefore(b, document.body.firstChild);
  }, 2500);
})();
