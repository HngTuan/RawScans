/* =============================================================================
 * vx-shell.js — khung dùng chung cho mọi trang VisionBox (Cloudflare Pages)
 *  - App bar + điều hướng thống nhất 4 tab (Dịch manga · Hiệu đính · Context · Dịch hàng loạt)
 *  - Đồng bộ giao diện sáng/tối + hiệu ứng lan tròn mượt mà giữa các trang
 *  - Service worker: cache tăng tốc, tự thông báo khi có bản cập nhật mới
 * ========================================================================== */
(function () {
  'use strict';
  if (window.VX && window.VX.shell) return;
  const VX = (window.VX = window.VX || {});
  const LS_THEME = 'vx_theme';

  const here = (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/i, '') || 'index';
  const ICON = {
    translate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
    proofread: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/><path d="m15 5 3 3"/></svg>',
    studio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/><path d="M19 17v4"/><path d="M17 19h4"/></svg>',
    batch: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    logo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M8 12h8"/><path d="M12 8v8"/></svg>'
  };

  const PAGES = [
    { key: 'index', href: 'index.html', label: 'Dịch manga', icon: ICON.translate },
    { key: 'proofread', href: 'proofread.html', label: 'Hiệu đính', icon: ICON.proofread },
    { key: 'context', href: 'context.html', label: 'Context', icon: ICON.studio },
    { key: 'batch', href: 'batch.html', label: 'Dịch hàng loạt', icon: ICON.batch }
  ];

  /* ============================== TOAST ============================== */
  function toast(msg, ms) {
    let el = document.getElementById('vx-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vx-toast';
      el.className = 'vx-toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('on'), ms || 2400);
  }
  VX.toast = toast;

  /* ============================== THEME ============================== */
  const themeSelect = () => document.getElementById('theme-select');
  const isLight = () => document.body.classList.contains('light-theme');

  function applyStoredTheme() {
    let t = null;
    try {
      t = localStorage.getItem(LS_THEME);
      if (!t) {
        const c = JSON.parse(localStorage.getItem('visionbox_config_cache_v1') || '{}');
        t = c.theme || (c.darkMode === false ? 'light' : 'dark');
        if (t) localStorage.setItem(LS_THEME, t);
      }
    } catch (_) {}
    document.body.classList.toggle('light-theme', t === 'light');
    document.documentElement.classList.toggle('vx-light', t === 'light');
  }

  function applyNext(next) {
    const sel = themeSelect();
    if (sel) { sel.value = next; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    document.body.classList.toggle('light-theme', next === 'light');
    document.documentElement.classList.toggle('vx-light', next === 'light');
    try { localStorage.setItem(LS_THEME, next); } catch (_) {}
    syncThemeBtn();
  }

  function toggleTheme() {
    const next = isLight() ? 'dark' : 'light';
    const btn = document.getElementById('vx-theme-btn');
    const r = btn ? btn.getBoundingClientRect() : { left: innerWidth - 30, top: 30, width: 0, height: 0 };
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const rad = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 2;
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return applyNext(next);
    if (document.startViewTransition) {
      const root = document.documentElement;
      root.classList.add('vx-vt');
      const t = document.startViewTransition(() => applyNext(next));
      t.ready.then(() => {
        root.animate(
          { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + rad + 'px at ' + x + 'px ' + y + 'px)'] },
          { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' }
        );
      }).catch(() => {});
      t.finished.finally(() => root.classList.remove('vx-vt'));
      return;
    }
    const ov = document.createElement('div');
    ov.className = 'vx-reveal';
    ov.style.background = next === 'light' ? '#f6f6f8' : '#14161c';
    ov.style.clipPath = 'circle(0px at ' + x + 'px ' + y + 'px)';
    document.body.appendChild(ov);
    const an = ov.animate(
      { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + rad + 'px at ' + x + 'px ' + y + 'px)'] },
      { duration: 600, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }
    );
    an.onfinish = () => { applyNext(next); requestAnimationFrame(() => ov.remove()); };
  }

  function syncThemeBtn() {
    const b = document.getElementById('vx-theme-btn');
    if (b) {
      b.innerHTML = isLight() ? ICON.moon : ICON.sun;
      b.title = isLight() ? 'Chuyển giao diện tối' : 'Chuyển giao diện sáng';
    }
    const m = document.querySelector('meta[name="theme-color"]');
    if (m) m.content = isLight() ? '#f6f6f8' : '#14161c';
  }

  /* ============================== APP BAR ============================== */
  function buildBar() {
    if (document.querySelector('.vx-appbar')) return;
    const bar = document.createElement('header');
    bar.className = 'vx-appbar';
    bar.innerHTML =
      `<a class="vx-brand" href="index.html" aria-label="VisionBox"><span class="vx-logo">${ICON.logo}</span>` +
      `<span><b>VisionBox</b></span></a>` +
      `<nav class="vx-nav" aria-label="Chức năng">` +
      PAGES.map(p => `<a class="vx-tab${p.key === here ? ' is-active' : ''}" href="${p.href}"${p.key === here ? ' aria-current="page"' : ''}>${p.icon}<span class="vx-tab-label">${p.label}</span></a>`).join('') +
      `</nav><div class="vx-actions">` +
      `<button type="button" class="vx-update-pill" id="vx-update-pill" title="Đã tải phiên bản mới">↻ Bản mới</button>` +
      `<button type="button" class="vx-iconbtn" id="vx-theme-btn"></button></div>`;
    document.body.insertBefore(bar, document.body.firstChild);
    document.getElementById('vx-theme-btn').onclick = toggleTheme;
    document.getElementById('vx-update-pill').onclick = () => location.reload();
    syncThemeBtn();
    new MutationObserver(() => { syncThemeBtn(); })
      .observe(document.body, { attributes: true, attributeFilter: ['class'] });
    requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('vx-ready')));
  }

  function enhancePage() {
    document.body.classList.add('vx-page', 'vx-' + (here === 'index' ? 'home' : here));
    document.querySelectorAll('.vbs-card > h2, .vxp-step-head > h2').forEach(h => {
      const m = /^(\d+)\.\s*/.exec(h.firstChild && h.firstChild.nodeType === 3 ? h.firstChild.nodeValue : '');
      if (m) {
        h.firstChild.nodeValue = h.firstChild.nodeValue.slice(m[0].length);
        const s = document.createElement('span');
        s.className = 'vx-step';
        s.textContent = m[1];
        h.insertBefore(s, h.firstChild);
      }
    });
  }

  /* ============================== SERVICE WORKER ============================== */
  function busy() {
    return !!(
      (window.VBS && (
        (VBS.batch && VBS.batch.state && VBS.batch.state.running) ||
        (VBS.context && VBS.context.running) ||
        (VBS.proof && VBS.proof.state && VBS.proof.state.running)
      )) ||
      document.querySelector('.manga-item.processing, .status-processing')
    );
  }

  async function registerSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      let hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) { hadController = true; return; }
        const pill = document.getElementById('vx-update-pill');
        if (pill) pill.classList.add('on');
        toast('Đã có phiên bản mới — bấm "↻ Bản mới" hoặc tải lại trang.', 5000);
      });
      const poll = () => { if (!busy()) reg.update().catch(() => {}); };
      setInterval(poll, 20 * 60000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });
    } catch (e) { console.warn('[VX] SW lỗi:', e); }
  }

  /* ============================== BOOT ============================== */
  function boot() {
    applyStoredTheme();
    buildBar();
    enhancePage();
    registerSW();
  }
  VX.shell = { pages: PAGES, toast, here };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 0));
  else setTimeout(boot, 0);
})();
