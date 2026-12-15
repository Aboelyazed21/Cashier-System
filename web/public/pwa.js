/* Service worker, install bar, backup reminder. */
(() => {
  /* The worker precaches the app, so it also decides which build a tab runs. Two rules keep a new
     deploy from being masked by the old cache: never let the browser serve sw.js from its own HTTP
     cache, and when a new worker takes control, reload the page once so it runs the new build.
     The reload is guarded so it cannot loop. */
  if ('serviceWorker' in navigator) window.addEventListener('load', async () => {
    try {
      /* was this page already under a worker when it loaded? If not, this is a first visit and the
         worker finishing its install is not a new build arriving. */
      const wasControlled = !!navigator.serviceWorker.controller;
      const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
      /* One reload, then let the flag clear so the next deploy can reload again. */
      const reloadOnce = () => {
        try { if (sessionStorage.getItem('sw_reloaded') === '1') return; sessionStorage.setItem('sw_reloaded', '1'); } catch (e) { /* private mode */ }
        location.reload();
        setTimeout(() => { try { sessionStorage.removeItem('sw_reloaded'); } catch (e) { /* ignore */ } }, 10000);
      };
      /* A new worker reaching "activated" while this page is already controlled means the build on
         disk is newer than the one running here: reload so the tab runs it. On a first visit there
         is no controller yet, so nothing reloads. */
      const watch = (w) => {
        if (!w) return;
        w.addEventListener('statechange', () => { if (w.state === 'activated' && wasControlled) reloadOnce(); });
      };
      reg.addEventListener('updatefound', () => watch(reg.installing));
      watch(reg.waiting);
      reg.update().catch(() => {});
    } catch (e) { /* no worker: the app still runs, just without offline caching */ }
  });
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
