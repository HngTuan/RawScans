/* =============================================================================
 * vx-rawnews.js — RawNews Frontend:
 *   - Hero banner (không có BXH, nhãn chương hoàn toàn tiếng Việt qua RN_viChap)
 *   - Feed đa nguồn 24/24 (GigaViewer + MangaDex + AniList), tự động poll + làm mới
 *   - Tin tức & Bộ truyện sắp ra mắt / vừa khởi đăng (/api/news)
 *   - Danh sách chương 1 → mới nhất kèm link chính xác từng chương (/api/chapters)
 *   - Theo dõi truyện đồng bộ VX.lib, Lịch sử đọc, Đồng bộ KV/JSON, Đọc CBZ & Dịch Tab
 * ========================================================================== */
(function () {
  'use strict';
  const VX = window.VX;
  const VBS = window.VBS;
  if (!VX || !document.getElementById('rn-hero')) return;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const normKey = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
  const viChap = (raw, num) => window.RN_viChap ? window.RN_viChap(raw, num) : (num ? 'Chương ' + num : 'Mới');

  const LS_CACHE = 'rn_catalog_cache_v1';
  const LS_HIST = 'rn_history_v1';
  const LS_NOTIF = 'rn_notifs_v1';

  const ST = {
    tab: 'home',
    items: [],
    byKey: new Map(),
    news: { news: [], upcoming: [], debuts: [], loaded: false },
    newsFilter: 'all',
    history: [],
    notifs: [],
    heroIdx: 0,
    heroPlay: true,
    heroTimer: null,
    feedOffset: 0,
    visible: 30,
    view: 'grid',
    filters: { search: '', type: 'ALL', status: 'ALL', sort: 'newest', shelf: 'all', followQ: '' },
    chCache: new Map(),
    drawerSeries: null,
  };

  function compactNum(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(n);
  }
  function relTime(iso) {
    if (!iso) return 'vừa xong';
    const ms = typeof iso === 'number' ? iso : Date.parse(iso);
    if (!ms || isNaN(ms)) return '';
    const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
    if (m < 1) return 'vừa xong';
    if (m < 60) return m + ' phút trước';
    if (m < 1440) return Math.floor(m / 60) + ' giờ trước';
    return Math.floor(m / 1440) + ' ngày trước';
  }

  /* ============================== CACHE & STORE ============================== */
  function loadLocal() {
    try {
      const c = JSON.parse(localStorage.getItem(LS_CACHE) || 'null');
      if (c && Array.isArray(c.items)) {
        mergeFeedItems(c.items, false);
        if (c.news) ST.news = Object.assign({ news: [], upcoming: [], debuts: [], loaded: true }, c.news);
      }
    } catch (_) {}
    try { ST.history = JSON.parse(localStorage.getItem(LS_HIST) || '[]'); } catch (_) { ST.history = []; }
    try { ST.notifs = JSON.parse(localStorage.getItem(LS_NOTIF) || '[]'); } catch (_) { ST.notifs = []; }
  }
  function saveLocal() {
    try {
      localStorage.setItem(LS_CACHE, JSON.stringify({
        at: Date.now(),
        items: ST.items.slice(0, 260),
        news: ST.news.loaded ? { news: ST.news.news, upcoming: ST.news.upcoming, debuts: ST.news.debuts } : null,
      }));
    } catch (_) {}
  }
  function saveHistory() {
    try { localStorage.setItem(LS_HIST, JSON.stringify(ST.history.slice(0, 60))); } catch (_) {}
    updateBadges();
  }
  function saveNotifs() {
    try { localStorage.setItem(LS_NOTIF, JSON.stringify(ST.notifs.slice(0, 50))); } catch (_) {}
    renderNotifs();
  }

  /* ============================== FOLLOW BRIDGE (VX.lib) ============================== */
  function findFollowed(item) {
    if (!item) return null;
    if (item.al && VX.lib.get(item.al)) return VX.lib.get(item.al);
    if (VX.lib.get(item.id)) return VX.lib.get(item.id);
    const k1 = normKey(item.title), k2 = normKey(item.native);
    return VX.lib.items().find((it) => {
      if (it.mdId && item.mdId && it.mdId === item.mdId) return true;
      return VX.lib.titlesOf(it).some((t) => { const kt = normKey(t); return kt && (kt === k1 || (k2 && kt === k2)); });
    }) || null;
  }

  function toLibMeta(item) {
    const typeFormat = item.type === 'Manhwa' ? 'ONE_SHOT' : undefined;
    return {
      id: item.al || item.alId || item.id,
      idMal: item.mal || item.idMal || null,
      src: item.al || item.alId ? 'al' : 'md',
      title: { english: item.title, romaji: item.title, native: item.native || '' },
      cover: item.cover || '',
      format: item.format || (typeFormat ? 'MANGA' : 'MANGA'),
      status: item.status === 'Hoàn thành' ? 'FINISHED' : item.status === 'Tạm ngưng' ? 'HIATUS' : 'RELEASING',
      country: item.lang === 'ko' ? 'KR' : item.lang === 'zh' ? 'CN' : (item.country || 'JP'),
      genres: item.genres || [],
      chapters: parseFloat(item.chapter) || null,
      mdId: item.mdId || (/^[0-9a-f-]{36}$/.test(item.id) ? item.id : null),
    };
  }

  function toggleFollow(item) {
    const existing = findFollowed(item);
    if (existing && existing.follow !== false) {
      VX.lib.remove(existing.id);
      VX.toast('Đã bỏ theo dõi: ' + item.title);
    } else {
      const chNum = parseFloat(item.chapter) || null;
      const saved = VX.lib.upsert(toLibMeta(item), {
        follow: true,
        shelf: 'reading',
        latest: chNum,
        seenLatest: chNum,
        mdId: item.mdId || (/^[0-9a-f-]{36}$/.test(item.id) ? item.id : null),
        latestUrl: item.url || '',
        rawUrl: item.rawUrl || item.url || '',
      });
      VX.toast('Đã thêm vào Theo dõi: ' + VX.lib.displayTitle(saved));
    }
    updateBadges();
    renderActive();
  }

  function mergeFeedItems(arr, checkNotif = true) {
    let addedNotif = false;
    for (const raw of arr || []) {
      const it = {
        ...raw,
        chapterLabel: viChap(raw.chapterLabel, raw.chapter),
      };
      const k = normKey(it.title) || normKey(it.native) || String(it.id);
      const cur = ST.byKey.get(k);
      if (!cur) {
        ST.byKey.set(k, it);
        ST.items.push(it);
      } else {
        if (!cur.cover && it.cover) cur.cover = it.cover;
        if (!cur.desc && it.desc) cur.desc = it.desc;
        if (!cur.mdId && it.mdId) cur.mdId = it.mdId;
        if (!cur.al && it.al) cur.al = it.al;
        if (!cur.mal && it.mal) cur.mal = it.mal;
        if (!cur.rawUrl && it.rawUrl) cur.rawUrl = it.rawUrl;
        if ((it.popularity || 0) > (cur.popularity || 0)) cur.popularity = it.popularity;
        const oldCh = parseFloat(cur.chapter) || 0;
        const newCh = parseFloat(it.chapter) || 0;
        if (it.updatedAt && (!cur.updatedAt || Date.parse(it.updatedAt) > Date.parse(cur.updatedAt))) cur.updatedAt = it.updatedAt;
        if (newCh >= oldCh && it.chapter) {
          cur.chapter = it.chapter;
          cur.chapterLabel = it.chapterLabel;
          if (it.url && (it.official || !cur.official)) { cur.url = it.url; cur.official = it.official; cur.platform = it.platform; }
        }
      }
      // Đối chiếu nhanh với danh sách đang theo dõi → báo chương mới tức thì!
      if (checkNotif && it.chapter) {
        const fl = findFollowed(it);
        const newNum = parseFloat(it.chapter);
        if (fl && !isNaN(newNum) && newNum > (Number(fl.latest) || 0)) {
          VX.lib.patch(fl.id, { latest: newNum, newAt: Date.now(), updatedAt: Date.now(), latestUrl: it.url || fl.latestUrl });
          if (!ST.notifs.some(n => n.seriesId === fl.id && String(n.chapter) === String(newNum))) {
            ST.notifs.unshift({
              id: fl.id + '-' + newNum, seriesId: fl.id, title: VX.lib.displayTitle(fl),
              chapter: newNum, cover: fl.cover || it.cover || '', url: it.url || '', at: Date.now(), read: false,
            });
            addedNotif = true;
          }
        }
      }
    }
    ST.items.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
    if (addedNotif) saveNotifs();
  }

  /* ============================== API FETCHING 24/24 ============================== */
  async function loadFeed(offset = 0, fresh = false) {
    if (fresh) $('rn-live-text').textContent = 'Đang đồng bộ…';
    try {
      const u = `/api/feed?limit=100&offset=${offset}${fresh ? '&fresh=1' : ''}`;
      const r = await fetch(u);
      const d = await r.json();
      if (r.ok && Array.isArray(d.items)) {
        mergeFeedItems(d.items, true);
        ST.feedOffset = Math.max(ST.feedOffset, offset + 100);
        saveLocal();
        $('rn-live-text').textContent = 'Live 24/24 · ' + new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
        renderActive();
      }
    } catch (e) {
      $('rn-live-text').textContent = 'Live 24/24';
    }
  }

  async function loadNews(fresh = false) {
    try {
      const r = await fetch('/api/news' + (fresh ? '?fresh=1' : ''));
      const d = await r.json();
      if (r.ok) {
        ST.news = {
          news: Array.isArray(d.news) ? d.news : [],
          upcoming: Array.isArray(d.upcoming) ? d.upcoming : [],
          debuts: Array.isArray(d.debuts) ? d.debuts : [],
          loaded: true,
        };
        saveLocal();
        updateBadges();
        renderHomeNews();
        if (ST.tab === 'news') renderFullNews();
      }
    } catch (_) {}
  }

  /* ============================== HERO BANNER (KHÔNG TIẾNG NHẬT) ============================== */
  function renderHero() {
    const heroItems = ST.items.slice(0, 7);
    const box = $('rn-hero');
    if (!heroItems.length) {
      box.innerHTML = '<div class="rn-hero-inner"><div class="vx-skel" style="width:100%;height:210px"></div></div>';
      return;
    }
    ST.heroIdx = ((ST.heroIdx % heroItems.length) + heroItems.length) % heroItems.length;
    const it = heroItems[ST.heroIdx];
    const chapTxt = viChap(it.chapterLabel, it.chapter);
    const fl = findFollowed(it);

    box.innerHTML = `
      <div class="rn-hero-inner">
        <div class="rn-hero-info">
          <div class="rn-hero-meta">
            <span class="rn-pill time">${esc(relTime(it.updatedAt))}</span>
            <span class="rn-pill status">${esc(it.status || 'Còn tiếp')}</span>
            <span class="rn-pill">${esc(it.type || 'Manga')}</span>
            ${(it.genres || []).slice(0, 3).map(g => `<span class="rn-pill">${esc(g)}</span>`).join('')}
          </div>
          <h1 class="rn-hero-title">${esc(it.title)}</h1>
          <p class="rn-hero-desc">${esc(it.desc || it.native || '')}</p>
          <p class="rn-hero-src">Nguồn chính thức: <b>${esc(it.platform || 'Chính thức')}</b>${it.native ? ' · ' + esc(it.native) : ''}</p>
          <div class="rn-hero-actions">
            <a class="rn-hero-btn-main" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" data-read-hero="1">📖 Đọc truyện</a>
            <button type="button" class="rn-hero-btn-sec" id="rn-hero-chlist">📋 ${esc(chapTxt)} · Danh sách 1→cuối →</button>
            <button type="button" class="rn-hero-btn-sec" id="rn-hero-fl">${fl ? '✓ Đang theo dõi' : '+ Theo dõi'}</button>
          </div>
          <div class="rn-hero-stats">
            <span><b>${compactNum(it.popularity || 50000)}</b> lượt quan tâm</span>
            <span><b>${esc(chapTxt)}</b> mới nhất</span>
          </div>
        </div>
        <div class="rn-hero-cover" id="rn-hero-cover" title="Xem chi tiết & danh sách chương">
          ${it.cover ? `<img src="${esc(it.cover)}" alt="${esc(it.title)}" referrerpolicy="no-referrer">` : `<div class="rn-cover-ph">${esc(it.title)}</div>`}
        </div>
      </div>`;

    $('rn-hero-dots').innerHTML = heroItems.map((_, i) => `<button type="button" class="rn-hero-dot${i === ST.heroIdx ? ' on' : ''}" data-dot="${i}" aria-label="Slide ${i + 1}"></button>`).join('');
    $('rn-hero-chlist').onclick = () => openDrawer(it, true);
    $('rn-hero-cover').onclick = () => openDrawer(it, false);
    $('rn-hero-fl').onclick = () => toggleFollow(it);
    const readLink = box.querySelector('[data-read-hero]');
    if (readLink) readLink.onclick = () => recordHistory(it, it.chapter, it.url);
  }

  function startHeroTimer() {
    clearInterval(ST.heroTimer);
    if (!ST.heroPlay) return;
    ST.heroTimer = setInterval(() => { if (ST.tab === 'home') { ST.heroIdx++; renderHero(); } }, 6500);
  }
  $('rn-hero-prev').onclick = () => { ST.heroIdx--; renderHero(); };
  $('rn-hero-next').onclick = () => { ST.heroIdx++; renderHero(); };
  $('rn-hero-pp').onclick = () => {
    ST.heroPlay = !ST.heroPlay;
    $('rn-hero-pp').textContent = ST.heroPlay ? '❚❚' : '▶';
    startHeroTimer();
  };
  $('rn-hero-dots').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dot]');
    if (b) { ST.heroIdx = +b.dataset.dot; renderHero(); }
  });

  /* ============================== TIN TỨC (RÚT GỌN TRÊN HOME & TAB TIN TỨC) ============================== */
  function renderHomeNews() {
    const el = $('rn-home-news');
    const list = ST.news.news.slice(0, 5);
    if (!list.length && ST.news.loaded) {
      el.innerHTML = '<div style="padding:16px" class="vx-muted">Chưa có bản tin mới — thử bấm Cập nhật sau ít phút.</div>';
      return;
    }
    if (!list.length) return;
    el.innerHTML = list.map(n => `
      <a class="rn-news-row" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">
        <div class="rn-news-thumb">${n.thumb ? `<img src="${esc(n.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '📰'}</div>
        <div class="rn-news-body">
          <div class="rn-news-title">${esc(n.title)}</div>
          <div class="rn-news-meta">${esc(n.source || 'Tin Manga')} · ${esc(relTime(n.at))}</div>
        </div>
      </a>`).join('');
  }
  $('rn-home-news-more').onclick = () => switchTab('news');

  function renderFullNews() {
    const el = $('rn-news-full');
    if (!ST.news.loaded) {
      el.innerHTML = '<div class="vx-card vx-empty">⟳ Đang tải tin tức &amp; danh sách truyện sắp ra mắt…</div>';
      return;
    }
    const f = ST.newsFilter;
    let html = '';
    if (f === 'all' || f === 'articles') {
      html += `<div class="rn-sec-head"><h3 class="rn-sec-title">📰 Tin tức &amp; Thông báo mới</h3></div>`;
      html += `<div class="rn-news-panel">` + (ST.news.news.length ? ST.news.news.map(n => `
        <a class="rn-news-row" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">
          <div class="rn-news-thumb" style="width:88px;height:66px">${n.thumb ? `<img src="${esc(n.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '📰'}</div>
          <div class="rn-news-body">
            <div class="rn-news-title">${esc(n.title)}</div>
            ${n.summary ? `<p class="rn-news-sum">${esc(n.summary)}</p>` : ''}
            <div class="rn-news-meta" style="margin-top:4px">${esc(n.source || 'Tin tức')} · ${esc(relTime(n.at))}</div>
          </div>
        </a>`).join('') : '<div style="padding:20px" class="vx-muted">Không có tin tức lúc này.</div>') + `</div>`;
    }
    const drawSeriesGroup = (heading, arr, tagText) => {
      if (!arr || !arr.length) return '';
      return `<div class="rn-sec-head" style="margin-top:16px"><h3 class="rn-sec-title">${heading} (${arr.length})</h3></div>` +
        `<div class="rn-upcoming-grid">` + arr.map(u => {
          const itemObj = { id: u.id, al: u.alId, idMal: u.idMal, title: u.title, native: u.native, cover: u.cover, desc: u.desc, genres: u.genres, country: u.country, format: u.format, url: u.url, status: tagText, platform: (u.links && u.links[0] && u.links[0].site) || 'AniList', popularity: u.popularity, links: u.links };
          const followed = !!findFollowed(itemObj);
          return `<article class="rn-up-card" data-up="${esc(u.id)}">
            ${u.cover ? `<img class="rn-up-cover" src="${esc(u.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="rn-up-cover"></div>'}
            <div class="rn-up-body">
              <h3>${esc(u.title)}</h3>
              <div class="rn-news-meta">${esc(u.author || u.native || '')}${u.start ? ' · Ra mắt: <b>' + esc(u.start) + '</b>' : ''}</div>
              <div class="vx-row" style="gap:4px"><span class="vx-chip red" style="padding:2px 8px;font-size:10.5px">${tagText}</span>${(u.genres || []).slice(0, 2).map(g => `<span class="vx-chip" style="padding:2px 7px;font-size:10.5px">${esc(g)}</span>`).join('')}</div>
              ${u.desc ? `<div class="rn-up-desc">${esc(u.desc)}</div>` : ''}
              <div class="vx-row" style="gap:6px;margin-top:auto">
                <button type="button" class="vx-btn sm ${followed ? '' : 'primary'}" data-up-fl="${esc(u.id)}">${followed ? '✓ Đang theo dõi' : '+ Theo dõi'}</button>
                <a class="vx-btn sm" href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">Chi tiết ↗</a>
              </div>
            </div>
          </article>`;
        }).join('') + `</div>`;
    };
    if (f === 'all' || f === 'upcoming') html += drawSeriesGroup('🚀 Bộ truyện mới sắp ra mắt', ST.news.upcoming, 'Sắp ra');
    if (f === 'all' || f === 'debuts') html += drawSeriesGroup('✨ Bộ truyện vừa khởi đăng gần đây', ST.news.debuts, 'Mới khởi đăng');
    el.innerHTML = html;

    el.querySelectorAll('[data-up-fl]').forEach((btn) => {
      btn.onclick = () => {
        const uid = btn.dataset.upFl;
        const u = [...ST.news.upcoming, ...ST.news.debuts].find(x => x.id === uid);
        if (!u) return;
        toggleFollow({ id: u.id, al: u.alId, mal: u.idMal, title: u.title, native: u.native, cover: u.cover, desc: u.desc, genres: u.genres, country: u.country, format: u.format, url: u.url, status: u.kind === 'upcoming' ? 'Sắp ra' : 'Còn tiếp' });
        renderFullNews();
      };
    });
  }
  $('rn-news-filter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-nf]');
    if (!b) return;
    ST.newsFilter = b.dataset.nf;
    $('rn-news-filter').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    renderFullNews();
  });
  $('rn-news-refresh').onclick = async () => {
    $('rn-news-refresh').disabled = true;
    await loadNews(true);
    $('rn-news-refresh').disabled = false;
    VX.toast('Đã làm mới tin tức tiếng Việt!');
  };

  /* ============================== FEED CHÍNH ============================== */
  function filteredItems() {
    const q = ST.filters.search.trim().toLowerCase();
    const list = ST.items.filter((it) => {
      if (ST.filters.type !== 'ALL' && it.type !== ST.filters.type) return false;
      if (ST.filters.status !== 'ALL' && (it.status || 'Còn tiếp') !== ST.filters.status) return false;
      if (q) {
        const hay = `${it.title} ${it.native} ${it.platform} ${(it.genres || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (ST.filters.sort === 'popular') list.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    else if (ST.filters.sort === 'chapter') list.sort((a, b) => (parseFloat(b.chapter) || 0) - (parseFloat(a.chapter) || 0));
    else list.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
    return list;
  }

  function renderFeed() {
    const all = filteredItems();
    const slice = all.slice(0, ST.visible);
    $('rn-catalog-count').textContent = `(${ST.items.length.toLocaleString('vi-VN')} bộ đã đồng bộ)`;
    const q = ST.filters.search.trim();
    const rb = $('rn-remote-bar');
    if (q.length >= 2) {
      rb.style.display = 'block';
      $('rn-remote-msg').textContent = `Tìm thấy ${all.length} bộ trong kho cho “${q}”.`;
    } else rb.style.display = 'none';

    const box = $('rn-feed');
    if (!slice.length) {
      box.innerHTML = '<div class="vx-card vx-empty">Chưa có bộ nào khớp bộ lọc — bấm <b>Tìm mở rộng</b> phía trên hoặc Xoá bộ lọc.</div>';
      $('rn-load-more').hidden = true;
      return;
    }

    if (ST.view === 'grid') {
      box.innerHTML = `<div class="rn-grid">` + slice.map((it) => {
        const fl = !!findFollowed(it);
        const chapTxt = viChap(it.chapterLabel, it.chapter);
        return `<article class="rn-card" data-rn-id="${esc(it.id)}">
          <div class="rn-cover" data-act="open">
            ${it.cover ? `<img src="${esc(it.cover)}" alt="${esc(it.title)}" loading="lazy" referrerpolicy="no-referrer">` : `<div class="rn-cover-ph">${esc(it.title)}</div>`}
            <div class="rn-cover-top">
              <span class="rn-badge-dark">${esc(it.type || 'Manga')}</span>
              <button type="button" class="rn-bm-btn${fl ? ' on' : ''}" data-act="follow" title="${fl ? 'Bỏ theo dõi' : 'Theo dõi'}">🔖</button>
            </div>
            <div class="rn-cover-bot">
              <span class="rn-chap-pill">${esc(chapTxt)}</span>
              <span>${esc(relTime(it.updatedAt))}</span>
            </div>
          </div>
          <div class="rn-card-body">
            <div class="rn-card-title" data-act="open" title="${esc(it.title)}">${esc(it.title)}</div>
            <div class="rn-card-meta"><span>${esc(it.platform || 'Chính thức')}</span><span>${esc(it.status || '')}</span></div>
            <div class="rn-card-actions">
              <a class="vx-btn sm" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" data-act="read">Đọc</a>
              <button type="button" class="vx-btn sm primary" data-act="open">Chương 1→cuối</button>
            </div>
          </div>
        </article>`;
      }).join('') + `</div>`;
    } else {
      box.innerHTML = `<div class="rn-table">` + slice.map((it) => {
        const fl = !!findFollowed(it);
        return `<div class="rn-table-row" data-rn-id="${esc(it.id)}">
          <div class="vx-row" style="min-width:0;flex:1 1 auto;flex-wrap:nowrap" data-act="open">
            ${it.cover ? `<img src="${esc(it.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
            <div style="min-width:0">
              <div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(it.title)}</div>
              <div class="rn-news-meta">${esc(it.native || '')} · ${esc(it.platform || '')} · ${esc(relTime(it.updatedAt))}</div>
            </div>
          </div>
          <div class="vx-row" style="flex:0 0 auto">
            <span class="vx-chip red">${esc(viChap(it.chapterLabel, it.chapter))}</span>
            <button type="button" class="vx-btn sm" data-act="follow">${fl ? '✓' : '+ Theo dõi'}</button>
            <a class="vx-btn sm primary" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" data-act="read">Đọc ↗</a>
          </div>
        </div>`;
      }).join('') + `</div>`;
    }
    $('rn-load-more').hidden = false;
    $('rn-load-more').textContent = all.length > slice.length
      ? `Xem thêm (${slice.length} / ${all.length} bộ) ↓`
      : 'Tải thêm truyện mới từ máy chủ ↓';
  }

  $('rn-feed').addEventListener('click', (e) => {
    const row = e.target.closest('[data-rn-id]');
    if (!row) return;
    const id = row.dataset.rnId;
    const it = ST.items.find(x => String(x.id) === id);
    if (!it) return;
    const act = e.target.closest('[data-act]')?.dataset.act || 'open';
    if (act === 'follow') { e.preventDefault(); toggleFollow(it); }
    else if (act === 'read') { recordHistory(it, it.chapter, it.url); }
    else openDrawer(it, false);
  });

  $('rn-load-more').onclick = async () => {
    const total = filteredItems().length;
    if (ST.visible < total) { ST.visible += 30; renderFeed(); }
    else { ST.visible += 40; await loadFeed(ST.feedOffset, false); }
  };

  $('rn-search-remote').onclick = async () => {
    const q = ST.filters.search.trim();
    if (!q) return;
    $('rn-search-remote').disabled = true;
    $('rn-search-remote').textContent = '⟳ Đang tìm…';
    try {
      const res = await fetch('/api/search?q=' + encodeURIComponent(q));
      const d = await res.json();
      if (res.ok && Array.isArray(d.items)) {
        const mapped = d.items.map(m => ({
          id: 'al-' + m.id, al: String(m.id), mal: m.idMal || null,
          title: m.title?.english || m.title?.romaji || m.title?.native || 'Không tên',
          native: m.title?.native || m.title?.romaji || '',
          cover: m.cover || '', desc: '', genres: m.genres || [],
          chapter: m.chapters ? String(m.chapters) : '', chapterLabel: m.chapters ? 'Chương ' + m.chapters : 'Mới',
          status: m.status === 'FINISHED' ? 'Hoàn thành' : m.status === 'HIATUS' ? 'Tạm ngưng' : 'Còn tiếp',
          type: m.country === 'KR' ? 'Manhwa' : m.country === 'CN' ? 'Manhua' : 'Manga',
          platform: 'AniList', url: `https://anilist.co/manga/${m.id}`,
          updatedAt: new Date().toISOString(), popularity: m.popularity || 1000,
          lang: (m.country || 'JP').toLowerCase(),
        }));
        mergeFeedItems(mapped, false);
        saveLocal();
        renderFeed();
        VX.toast(`Đã tìm thêm ${mapped.length} bộ khớp “${q}”.`);
      }
    } finally {
      $('rn-search-remote').disabled = false;
      $('rn-search-remote').textContent = '🔎 Tìm mở rộng trên AniList & MangaDex';
    }
  };

  /* ============================== THEO DÕI (UNIFIED VX.lib) ============================== */
  function renderFollowing() {
    const all = VX.lib.items().filter(it => it.follow !== false);
    const news = all.filter(VX.lib.isNew);
    $('rn-follow-stats').innerHTML =
      `<div class="rn-stat"><b>${all.length}</b><span>Bộ đang theo dõi</span></div>` +
      `<div class="rn-stat hi"><b>${news.length}</b><span>Có chương mới</span></div>` +
      `<div class="rn-stat"><b>${all.filter(x => (x.shelf || 'reading') === 'reading').length}</b><span>Đang đọc</span></div>` +
      `<div class="rn-stat"><b>${all.reduce((n, x) => n + (Number(x.progress) || 0), 0)}</b><span>Tổng chương đã đọc</span></div>`;

    $('rn-follow-sub').textContent = VX.lib.checking
      ? '⟳ Đang kiểm tra chương mới nhất…'
      : (VX.lib.data.lastCheck ? 'Cập nhật gần nhất: ' + relTime(VX.lib.data.lastCheck) : 'Tự động dò chương mới nhất 24/24');

    const q = ST.filters.followQ.trim().toLowerCase();
    const list = all.filter((it) => {
      if (ST.filters.shelf === 'new' && !VX.lib.isNew(it)) return false;
      if (ST.filters.shelf !== 'all' && ST.filters.shelf !== 'new' && (it.shelf || 'reading') !== ST.filters.shelf) return false;
      if (q && !VX.lib.titlesOf(it).join(' ').toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => Number(VX.lib.isNew(b)) - Number(VX.lib.isNew(a)) || (b.updatedAt || 0) - (a.updatedAt || 0));

    const grid = $('rn-follow-grid');
    if (!list.length) {
      grid.innerHTML = '<div class="vx-card vx-empty" style="grid-column:1/-1">Chưa có bộ nào trong danh sách theo dõi khớp bộ lọc. Bấm 🔖 trên bất kỳ truyện nào ở tab Mới cập nhật để theo dõi!</div>';
      return;
    }
    grid.innerHTML = list.map((it) => {
      const hasNew = VX.lib.isNew(it);
      const title = VX.lib.displayTitle(it);
      const prog = Number(it.progress) || 0;
      return `<article class="rn-card${hasNew ? ' has-new' : ''}" data-fl-id="${esc(it.id)}">
        <div class="rn-cover" data-act="detail">
          ${it.cover ? `<img src="${esc(it.cover)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer">` : `<div class="rn-cover-ph">${esc(title)}</div>`}
          <div class="rn-cover-top">
            <span class="rn-badge-dark${hasNew ? ' rn-badge-new' : ''}">${hasNew ? 'MỚI · Ch.' + esc(it.latest) : esc(it.country || 'Manga')}</span>
            <button type="button" class="rn-bm-btn on" data-act="unfollow" title="Bỏ theo dõi">🔖</button>
          </div>
          <div class="rn-cover-bot">
            <span class="rn-chap-pill">Đọc: Ch.${prog}</span>
            <span>Mới nhất: ${it.latest != null ? 'Ch.' + it.latest : '...'}</span>
          </div>
        </div>
        <div class="rn-card-body">
          <div class="rn-card-title" data-act="detail">${esc(title)}</div>
          <div class="rn-card-meta"><span>${it.checkedAt ? 'Dò ' + relTime(it.checkedAt) : ''}</span>${hasNew ? '<button type="button" class="vx-btn sm ghost" data-act="seen" style="padding:1px 6px;font-size:11px">✓ Đã xem</button>' : ''}</div>
          <div class="rn-card-actions">
            <button type="button" class="vx-btn sm" data-act="inc">+1 chap</button>
            <button type="button" class="vx-btn sm" data-act="ctx" title="Mở sang Context">✨ Context</button>
          </div>
        </div>
      </article>`;
    }).join('');
  }

  $('rn-follow-grid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-fl-id]');
    if (!card) return;
    const id = card.dataset.flId;
    const it = VX.lib.get(id);
    if (!it) return;
    const act = e.target.closest('[data-act]')?.dataset.act || 'detail';
    if (act === 'unfollow') VX.lib.remove(id);
    else if (act === 'inc') {
      const next = (Number(it.progress) || 0) + 1;
      VX.lib.patch(id, Object.assign({ progress: next }, it.latest != null && next >= it.latest ? { seenLatest: it.latest } : {}));
    } else if (act === 'seen') VX.lib.patch(id, { seenLatest: it.latest });
    else if (act === 'ctx') sendToContext({ id: it.id, al: /^\d+$/.test(it.id) ? it.id : null, mal: it.idMal, mdId: it.mdId, title: VX.lib.displayTitle(it), native: it.title?.native || '', cover: it.cover });
    else {
      openDrawer({
        id: it.id, al: /^\d+$/.test(it.id) ? it.id : null, mal: it.idMal, mdId: it.mdId,
        title: VX.lib.displayTitle(it), native: it.title?.native || '', cover: it.cover,
        chapter: it.latest != null ? String(it.latest) : (it.chaptersTotal ? String(it.chaptersTotal) : ''),
        url: it.latestUrl || `https://anilist.co/manga/${it.id}`, rawUrl: it.rawUrl || '', platform: 'Đang theo dõi',
      }, true);
    }
  });

  $('rn-check-follow').onclick = async () => {
    $('rn-check-follow').disabled = true;
    await VX.lib.check({ force: true });
    $('rn-check-follow').disabled = false;
    renderFollowing();
  };
  document.querySelectorAll('[data-shelf]').forEach((b) => {
    b.onclick = () => {
      ST.filters.shelf = b.dataset.shelf;
      document.querySelectorAll('[data-shelf]').forEach(x => x.classList.toggle('on', x === b));
      renderFollowing();
    };
  });
  $('rn-follow-q').oninput = (e) => { ST.filters.followQ = e.target.value; renderFollowing(); };
  VX.lib.onChange(() => { updateBadges(); if (ST.tab === 'following') renderFollowing(); });

  /* ============================== LỊCH SỬ & THÔNG BÁO ============================== */
  function recordHistory(item, chap, url) {
    ST.history = [{
      id: item.id, al: item.al || null, mdId: item.mdId || null, title: item.title, native: item.native || '',
      cover: item.cover || '', platform: item.platform || '', chapter: chap || item.chapter || '?',
      url: url || item.url, at: Date.now(),
    }].concat(ST.history.filter(h => normKey(h.title) !== normKey(item.title)));
    saveHistory();
  }
  function renderHistory() {
    const el = $('rn-history-list');
    if (!ST.history.length) {
      el.innerHTML = '<div class="vx-card vx-empty">Chưa có lịch sử đọc nào. Khi bạn mở chi tiết hoặc đọc bất kỳ chương nào, lịch sử sẽ tự động lưu tại đây.</div>';
      return;
    }
    el.innerHTML = `<div class="rn-table">` + ST.history.map((h) => `
      <div class="rn-table-row" data-h-id="${esc(h.id)}">
        <div class="vx-row" style="min-width:0;flex:1 1 auto;flex-wrap:nowrap" data-act="open">
          ${h.cover ? `<img src="${esc(h.cover)}" alt="" referrerpolicy="no-referrer">` : ''}
          <div style="min-width:0">
            <div style="font-weight:700;font-size:13.5px">${esc(h.title)}</div>
            <div class="rn-news-meta">${esc(h.platform)} · Đã mở <b>Chương ${esc(h.chapter)}</b> · ${esc(relTime(h.at))}</div>
          </div>
        </div>
        <a class="vx-btn sm primary" href="${esc(h.url)}" target="_blank" rel="noopener noreferrer">Đọc tiếp ↗</a>
      </div>`).join('') + `</div>`;
    el.querySelectorAll('[data-h-id]').forEach((row) => {
      row.querySelector('[data-act="open"]').onclick = () => {
        const h = ST.history.find(x => String(x.id) === row.dataset.hId);
        if (h) openDrawer(h, true);
      };
    });
  }
  $('rn-clear-history').onclick = () => { ST.history = []; saveHistory(); renderHistory(); };

  function renderNotifs() {
    const unread = ST.notifs.filter(n => !n.read).length;
    const b = $('rn-notif-badge');
    b.textContent = String(unread);
    b.classList.toggle('on', unread > 0);
    const list = $('rn-notif-list');
    if (!ST.notifs.length) {
      list.innerHTML = '<div style="padding:18px;text-align:center" class="vx-muted">Chưa có thông báo chương mới.</div>';
      return;
    }
    list.innerHTML = ST.notifs.map(n => `
      <div class="rn-notif-item" data-nid="${esc(n.id)}">
        ${n.cover ? `<img src="${esc(n.cover)}" alt="" referrerpolicy="no-referrer">` : ''}
        <div style="min-width:0;flex:1 1 auto">
          <div style="font-weight:700;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(n.title)}</div>
          <div class="rn-news-meta">Đã có <b>Chương ${esc(n.chapter)}</b> · ${esc(relTime(n.at))}</div>
        </div>
        ${n.url ? `<a class="vx-btn sm primary" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">Đọc</a>` : ''}
      </div>`).join('');
  }
  $('rn-notif-btn').onclick = (e) => { e.stopPropagation(); $('rn-notif-pop').classList.toggle('on'); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.rn-notif-wrap')) $('rn-notif-pop').classList.remove('on'); });
  $('rn-notif-readall').onclick = () => { ST.notifs.forEach(n => n.read = true); saveNotifs(); };
  $('rn-notif-perm').onclick = async () => {
    if ('Notification' in window) {
      const p = await Notification.requestPermission();
      VX.toast(p === 'granted' ? 'Đã bật thông báo trình duyệt!' : 'Trình duyệt chưa cấp quyền thông báo.');
    }
  };

  /* ============================== NGĂN CHI TIẾT + LIST CHƯƠNG 1 → MỚI NHẤT ============================== */
  function drawChapters(res) {
    const box = $('rn-ch-wrap');
    if (!box) return;
    if (!res || !res.chapters || !res.chapters.length) {
      box.innerHTML = `<div class="vx-muted" style="font-size:13px;padding:12px 0">${esc(res?.error || 'Không tìm thấy danh sách chương đánh số cho bộ này.')}</div>`;
      return;
    }
    const chaps = res.chapters;
    const state = { q: '', asc: true, rangeIdx: 0, chunk: 100 };
    if (chaps.length > state.chunk) state.rangeIdx = Math.floor((chaps.length - 1) / state.chunk); // mặc định mở dải có chương mới nhất trước hoặc người dùng bấm về 1–100

    box.innerHTML = `
      <div class="vx-row">
        <b style="font-size:13.5px">📚 Danh sách chương (${chaps.length} chương · ${res.direct || 0} link trực tiếp)</b>
        <span class="vx-sp"></span>
        <button type="button" class="vx-btn sm" id="rn-ch-sort">1 → Mới nhất</button>
      </div>
      <div class="vx-row">
        <input type="text" class="vx-input" id="rn-ch-q" placeholder="Tìm nhanh số chương (VD: 1, 50, 232)…" style="height:34px;font-size:13px">
      </div>
      <div class="rn-ch-ranges" id="rn-ch-ranges"></div>
      <div class="rn-ch-list" id="rn-ch-list"></div>`;

    const paint = () => {
      const ordered = state.asc ? chaps : [...chaps].reverse();
      const q = state.q.trim().toLowerCase();
      let view = q ? ordered.filter(c => c.n.toLowerCase().includes(q) || (c.title || '').toLowerCase().includes(q)) : ordered;

      const rEl = $('rn-ch-ranges');
      if (!q && chaps.length > state.chunk) {
        const groups = Math.ceil(ordered.length / state.chunk);
        rEl.innerHTML = Array.from({ length: groups }, (_, gi) => {
          const s = ordered[gi * state.chunk].n;
          const e = ordered[Math.min(ordered.length - 1, (gi + 1) * state.chunk - 1)].n;
          return `<button type="button" class="vx-chip${gi === state.rangeIdx ? ' on' : ''}" data-gi="${gi}">Ch.${esc(s)}–${esc(e)}</button>`;
        }).join('');
        rEl.querySelectorAll('[data-gi]').forEach(b => { b.onclick = () => { state.rangeIdx = +b.dataset.gi; paint(); }; });
        view = ordered.slice(state.rangeIdx * state.chunk, (state.rangeIdx + 1) * state.chunk);
      } else rEl.innerHTML = '';

      $('rn-ch-sort').textContent = state.asc ? '1 → Mới nhất' : 'Mới nhất → 1';
      const lEl = $('rn-ch-list');
      lEl.innerHTML = view.map((c) => {
        const badge = c.missing
          ? '<span class="rn-ch-tag miss">Trang gốc</span>'
          : c.official
            ? `<span class="rn-ch-tag off">${esc(c.source || 'Chính thức')}</span>`
            : `<span class="rn-ch-tag${c.lang === 'vi' ? ' vi' : ''}">${esc((c.lang || 'RAW').toUpperCase())}</span>`;
        const alts = (c.alts || []).slice(0, 2).map(a => `<a class="rn-ch-tag${a.lang === 'vi' ? ' vi' : ''}" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer" title="Đọc bản ${(a.lang || '').toUpperCase()}">${esc((a.lang || 'alt').toUpperCase())}</a>`).join('');
        return `<div class="rn-ch-row">
          <a class="rn-ch-main" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" data-ch="${esc(c.n)}">
            <span class="rn-ch-num">Chương ${esc(c.n)}</span>
            ${c.title ? `<span class="rn-ch-title" title="${esc(c.title)}">${esc(c.title)}</span>` : ''}
          </a>
          <div class="rn-ch-badges">${alts}${badge}</div>
        </div>`;
      }).join('');
      lEl.querySelectorAll('[data-ch]').forEach((a) => {
        a.onclick = () => {
          recordHistory(ST.drawerSeries, a.dataset.ch, a.href);
          const fl = findFollowed(ST.drawerSeries);
          const cn = parseFloat(a.dataset.ch);
          if (fl && !isNaN(cn) && cn > (Number(fl.progress) || 0)) VX.lib.patch(fl.id, { progress: cn });
        };
      });
    };

    $('rn-ch-sort').onclick = () => { state.asc = !state.asc; state.rangeIdx = 0; paint(); };
    $('rn-ch-q').oninput = (e) => { state.q = e.target.value; paint(); };
    // Mặc định hiển thị dải bắt đầu từ Chương 1 để người dùng thấy ngay 1 → ...
    state.rangeIdx = 0;
    paint();
  }

  async function openDrawer(item, scrollToChapters) {
    ST.drawerSeries = item;
    recordHistory(item, item.chapter, item.url);
    const fl = findFollowed(item);
    const chapTxt = viChap(item.chapterLabel, item.chapter);

    $('rn-d-type').textContent = item.type || 'Manga';
    $('rn-d-plat').textContent = item.platform || 'Chính thức';
    const body = $('rn-d-body');
    body.innerHTML = `
      <div class="rn-d-top">
        ${item.cover ? `<img class="rn-d-cover" src="${esc(item.cover)}" alt="" referrerpolicy="no-referrer">` : '<div class="rn-d-cover"></div>'}
        <div style="min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:6px">
          <h2 class="vx-h" style="font-size:19px">${esc(item.title)}</h2>
          ${item.native ? `<div class="vx-muted" style="font-size:12.5px">${esc(item.native)}</div>` : ''}
          <div class="vx-row" style="gap:5px">
            <span class="vx-chip red">${esc(chapTxt)} mới nhất</span>
            ${item.status ? `<span class="vx-chip">${esc(item.status)}</span>` : ''}
            ${(item.genres || []).slice(0, 3).map(g => `<span class="vx-chip">${esc(g)}</span>`).join('')}
          </div>
        </div>
      </div>

      ${item.desc ? `<p style="margin:0;font-size:13.5px;line-height:1.58;color:var(--text)">${esc(item.desc)}</p>` : ''}

      <div class="vx-row">
        <button type="button" class="vx-btn ${fl ? '' : 'primary'}" id="rn-d-fl">${fl ? '✓ Đang theo dõi' : '+ Theo dõi'}</button>
        <a class="vx-btn primary" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer" id="rn-d-read">📖 Đọc mới nhất ↗</a>
        <button type="button" class="vx-btn" id="rn-d-ctx">✨ Nạp sang Context</button>
      </div>
      <div class="vx-row">
        <button type="button" class="vx-btn sm" id="rn-d-copy-title">📋 Copy tên gốc</button>
        <button type="button" class="vx-btn sm" id="rn-d-copy-url">🔗 Copy link gốc</button>
        ${(item.links || []).slice(0, 4).map(l => `<a class="vx-btn sm" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.site || 'Link gốc')} ↗</a>`).join('')}
      </div>

      <div class="rn-ch-box" id="rn-ch-wrap">
        <div class="vx-muted" style="font-size:13px;padding:10px 0">⟳ Đang tổng hợp danh sách chương 1 → mới nhất (NXB &amp; MangaDex)…</div>
      </div>`;

    $('rn-drawer-bg').classList.add('on');
    $('rn-drawer').classList.add('on');

    $('rn-d-fl').onclick = () => { toggleFollow(item); openDrawer(item, false); };
    $('rn-d-copy-title').onclick = () => VBS.file.copy(item.native || item.title);
    $('rn-d-copy-url').onclick = () => VBS.file.copy(item.url);
    $('rn-d-ctx').onclick = () => sendToContext(item);
    $('rn-d-read').onclick = () => recordHistory(item, item.chapter, item.url);

    if (scrollToChapters) setTimeout(() => { $('rn-ch-wrap')?.scrollIntoView({ block: 'start' }); }, 120);

    // Gọi /api/chapters (kèm cache tại client để bấm lại mở ngay tức thì)
    const ck = normKey(item.title) + '|' + (item.mdId || item.al || '');
    if (ST.chCache.has(ck)) { drawChapters(ST.chCache.get(ck)); return; }
    try {
      const qs = new URLSearchParams();
      if (item.mdId || /^[0-9a-f-]{36}$/.test(item.id || '')) qs.set('md', item.mdId || item.id);
      if (item.al) qs.set('al', item.al);
      if (item.mal) qs.set('mal', item.mal);
      if (item.title) qs.set('title', item.title);
      if (item.native) qs.set('native', item.native);
      if (item.rawUrl || item.url) qs.set('raw', item.rawUrl || item.url);
      if (item.chapter) qs.set('latest', item.chapter);
      const r = await fetch('/api/chapters?' + qs.toString());
      const d = await r.json();
      if (ST.drawerSeries === item) {
        if (d.found && d.chapters?.length) ST.chCache.set(ck, d);
        drawChapters(d);
      }
    } catch (e) {
      if ($('rn-ch-wrap')) $('rn-ch-wrap').innerHTML = `<div class="vx-muted" style="font-size:13px">Không tải được danh sách chương: ${esc(e.message)}</div>`;
    }
  }
  function closeDrawer() {
    $('rn-drawer-bg').classList.remove('on');
    $('rn-drawer').classList.remove('on');
  }
  $('rn-d-close').onclick = closeDrawer;
  $('rn-drawer-bg').onclick = closeDrawer;

  async function sendToContext(item) {
    let seed = { id: item.al || item.id, title: { english: item.title, native: item.native || '' }, description: item.desc || '', genres: item.genres || [], cover: item.cover || '', characters: [] };
    if (item.al) {
      try {
        const r = await fetch('/api/series?id=' + encodeURIComponent(item.al));
        if (r.ok) seed = await r.json();
      } catch (_) {}
    }
    try { sessionStorage.setItem('vx_studio_seed', JSON.stringify(seed)); } catch (_) {}
    location.href = 'context.html?seed=' + encodeURIComponent(seed.id || '');
  }

  /* ============================== ĐỒNG BỘ / SAO LƯU & CÀI ĐẶT 24/24 ============================== */
  function buildBackupPayload() {
    return { app: 'rawscans', at: new Date().toISOString(), library: VX.lib.data, history: ST.history, studioCurrent: localStorage.getItem('vbs_context_current_v1') || '', studioLib: JSON.parse(localStorage.getItem('vbs_context_lib_v1') || '[]') };
  }
  function restoreBackupPayload(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('File không hợp lệ');
    if (obj.library && obj.library.items) VX.lib.replaceAll(obj.library);
    if (Array.isArray(obj.history)) { ST.history = obj.history; saveHistory(); }
    if (typeof obj.studioCurrent === 'string' && obj.studioCurrent) localStorage.setItem('vbs_context_current_v1', obj.studioCurrent);
    if (Array.isArray(obj.studioLib) && obj.studioLib.length) localStorage.setItem('vbs_context_lib_v1', JSON.stringify(obj.studioLib));
    renderActive();
  }
  async function encodeOffline(str) {
    if (window.CompressionStream) {
      const cs = new CompressionStream('deflate-raw'); const w = cs.writable.getWriter();
      w.write(new TextEncoder().encode(str)); w.close();
      const buf = new Uint8Array(await new Response(cs.readable).arrayBuffer());
      let bin = ''; buf.forEach(b => bin += String.fromCharCode(b));
      return 'VX1:' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    return 'VX0:' + btoa(unescape(encodeURIComponent(str)));
  }
  async function decodeOffline(code) {
    if (code.startsWith('VX1:')) {
      const bin = atob(code.slice(4).replace(/-/g, '+').replace(/_/g, '/'));
      const ds = new DecompressionStream('deflate-raw'); const w = ds.writable.getWriter();
      w.write(Uint8Array.from(bin, c => c.charCodeAt(0))); w.close();
      return await new Response(ds.readable).text();
    }
    if (code.startsWith('VX0:')) return decodeURIComponent(escape(atob(code.slice(4))));
    throw new Error('Mã đồng bộ không hợp lệ');
  }
  $('rn-open-sync').onclick = () => $('l-sync-modal').classList.add('on');
  $('l-sync-close').onclick = () => $('l-sync-modal').classList.remove('on');
  $('l-sync-modal').onclick = (e) => { if (e.target.id === 'l-sync-modal') $('l-sync-modal').classList.remove('on'); };
  $('l-export-json').onclick = () => VBS.file.download(new Blob([JSON.stringify(buildBackupPayload(), null, 2)], { type: 'application/json;charset=utf-8' }), `rawscans-backup-${new Date().toISOString().slice(0, 10)}.json`);
  $('l-import-json').onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try { restoreBackupPayload(JSON.parse(await f.text())); VX.toast('Đã khôi phục sao lưu!'); $('l-sync-modal').classList.remove('on'); }
    catch (err) { alert('Lỗi: ' + err.message); }
    e.target.value = '';
  };
  $('l-gen-code').onclick = async () => {
    const raw = JSON.stringify(buildBackupPayload());
    try {
      const r = await fetch('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
      if (r.ok) { const d = await r.json(); $('l-sync-code').value = d.code; VX.toast(`Đã tạo mã KV (${d.expiresInDays} ngày)`); return; }
    } catch (_) {}
    $('l-sync-code').value = await encodeOffline(raw); VX.toast('Đã tạo mã nén ngoại tuyến.');
  };
  $('l-copy-code').onclick = () => VBS.file.copy($('l-sync-code').value.trim());
  $('l-apply-code').onclick = async () => {
    const code = $('l-sync-code').value.trim(); if (!code) return;
    try {
      let raw;
      if (/^[A-Z0-9]{8}$/i.test(code)) {
        const r = await fetch('/api/sync?code=' + encodeURIComponent(code.toUpperCase()));
        if (!r.ok) throw new Error('Không tìm thấy mã');
        raw = await r.text();
      } else raw = await decodeOffline(code);
      restoreBackupPayload(JSON.parse(raw));
      VX.toast('Đã đồng bộ xong!'); $('l-sync-modal').classList.remove('on');
    } catch (err) { alert(err.message); }
  };

  $('rn-open-auto').onclick = () => {
    const s = VX.lib.data.settings || {};
    $('l-interval').value = s.interval || 15; $('l-notify').checked = !!s.notify;
    $('l-auto-modal').classList.add('on');
  };
  $('l-auto-close').onclick = () => $('l-auto-modal').classList.remove('on');
  $('l-auto-modal').onclick = (e) => { if (e.target.id === 'l-auto-modal') $('l-auto-modal').classList.remove('on'); };
  $('l-auto-save').onclick = async () => {
    const interval = Math.max(5, Math.min(720, parseInt($('l-interval').value, 10) || 15));
    let notify = $('l-notify').checked;
    if (notify && 'Notification' in window && Notification.permission !== 'granted') {
      notify = (await Notification.requestPermission()) === 'granted';
    }
    VX.lib.data.settings = { interval, notify };
    VX.lib.save(); $('l-auto-modal').classList.remove('on');
    VX.toast(`Đã lưu: tự động kiểm tra mỗi ${interval} phút.`);
  };

  /* ============================== ĐỌC CBZ/ZIP & DỊCH TAB ============================== */
  const R = { chapters: [], chIdx: 0, pageIdx: 0, urls: [] };
  const IMG_RE = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
  function revokeReaderUrls() { R.urls.forEach(u => URL.revokeObjectURL(u)); R.urls = []; }
  async function loadReaderFiles(files) {
    const arr = Array.from(files || []); if (!arr.length) return;
    const chs = [];
    for (const f of arr) {
      if (/\.(zip|cbz)$/i.test(f.name)) {
        const zc = await VBS.zipToChapters(f);
        zc.forEach(c => chs.push({ name: c.name === '(gốc)' ? f.name.replace(/\.(zip|cbz)$/i, '') : `${f.name.replace(/\.(zip|cbz)$/i, '')} / ${c.name}`, pages: c.pages }));
      }
    }
    const imgs = arr.filter(f => /^image\//.test(f.type) || IMG_RE.test(f.name));
    if (imgs.length) {
      const byDir = new Map();
      imgs.forEach(f => {
        const parts = (f.webkitRelativePath || f.name).split('/').filter(Boolean);
        const dir = parts.length > 1 ? parts.slice(0, -1).join(' / ') : 'Ảnh mở từ máy';
        if (!byDir.has(dir)) byDir.set(dir, []);
        byDir.get(dir).push({ name: parts[parts.length - 1], blob: f });
      });
      for (const [name, pages] of byDir) { pages.sort((a, b) => VBS.coll.compare(a.name, b.name)); chs.push({ name, pages }); }
    }
    if (!chs.length) { VX.toast('Không tìm thấy ảnh hợp lệ.'); return; }
    chs.sort((a, b) => VBS.coll.compare(a.name, b.name));
    R.chapters = chs; R.chIdx = 0; R.pageIdx = 0;
    $('r-chap').innerHTML = chs.map((c, i) => `<option value="${i}">${esc(c.name)} (${c.pages.length} trang)</option>`).join('');
    renderReader();
  }
  function renderReader() {
    revokeReaderUrls();
    const box = $('r-pages'), empty = $('r-empty'), pager = $('r-pager');
    if (!R.chapters.length) { empty.hidden = false; box.innerHTML = ''; pager.hidden = true; return; }
    empty.hidden = true;
    const ch = R.chapters[R.chIdx], mode = $('r-mode').value, fit = $('r-fit').value;
    box.className = `rn-pages ${fit}` + (mode === 'two' ? ' two' : '');
    let slice = ch.pages.map((p, idx) => ({ p, idx }));
    if (mode !== 'vertical') {
      R.pageIdx = Math.max(0, Math.min(ch.pages.length - 1, R.pageIdx));
      const span = mode === 'two' ? 2 : 1;
      slice = slice.slice(R.pageIdx, R.pageIdx + span);
      pager.hidden = false;
      $('r-pageinfo').textContent = `Trang ${R.pageIdx + 1}${span === 2 ? '–' + Math.min(ch.pages.length, R.pageIdx + 2) : ''} / ${ch.pages.length}`;
    } else pager.hidden = true;
    box.innerHTML = slice.map(({ p }) => {
      const u = URL.createObjectURL(p.blob); R.urls.push(u);
      return `<div class="rn-page"><img src="${u}" alt="${esc(p.name)}" loading="lazy">${p.trans ? `<div class="rn-page-trans">${esc(p.trans)}</div>` : ''}</div>`;
    }).join('');
  }
  $('r-files').onchange = e => { loadReaderFiles(e.target.files); e.target.value = ''; };
  $('r-folder').onchange = e => { loadReaderFiles(e.target.files); e.target.value = ''; };
  $('r-chap').onchange = e => { R.chIdx = parseInt(e.target.value, 10) || 0; R.pageIdx = 0; renderReader(); };
  $('r-mode').onchange = renderReader; $('r-fit').onchange = renderReader;
  $('r-prev').onclick = () => { R.pageIdx = Math.max(0, R.pageIdx - ($('r-mode').value === 'two' ? 2 : 1)); renderReader(); };
  $('r-next').onclick = () => { const ch = R.chapters[R.chIdx]; if (!ch) return; const s = $('r-mode').value === 'two' ? 2 : 1; if (R.pageIdx + s < ch.pages.length) { R.pageIdx += s; renderReader(); } };

  async function quickTranslateBlob(blob, srcLang) {
    if (!VBS.keys.load().length) { VBS.keyModal(); throw new Error('Hãy thêm Gemini API key.'); }
    const part = (await VBS.img.parts(blob, 1360, false))[0];
    const ctx = VBS.ctx.get();
    const prompt = [
      `Bạn là biên tập viên dịch truyện tranh chuyên nghiệp (${srcLang || 'Nhật/Hàn/Trung'} → Tiếng Việt).`,
      'Đọc toàn bộ bóng thoại trong trang truyện theo đúng thứ tự đọc và dịch tự nhiên sang tiếng Việt (mỗi bóng thoại 1 dòng).',
      ctx ? `\n--- HỒ SƠ NGỮ CẢNH ---\n${ctx.slice(0, 18000)}` : '',
    ].filter(Boolean).join('\n');
    const model = (window.VBModels && VBModels.ids()[0]) || 'gemini-2.5-flash';
    const r = await VBS.gemini.call(model, [{ text: prompt }, { inline_data: { mime_type: part.mime || 'image/webp', data: part.data || part } }], { maxTokens: 2048, fast: true });
    return r.text;
  }
  $('r-trans-page').onclick = async () => {
    const ch = R.chapters[R.chIdx]; if (!ch) { VX.toast('Chưa mở chương nào.'); return; }
    const mode = $('r-mode').value;
    const targets = mode === 'vertical' ? ch.pages.slice(0, 6) : ch.pages.slice(R.pageIdx, R.pageIdx + (mode === 'two' ? 2 : 1));
    $('r-trans-page').disabled = true; $('r-trans-page').textContent = '⟳ Đang dịch…';
    try { for (const p of targets) if (!p.trans) p.trans = await quickTranslateBlob(p.blob); renderReader(); }
    catch (e) { VX.toast(e.message, 3500); }
    finally { $('r-trans-page').disabled = false; $('r-trans-page').textContent = '⚡ Dịch nhanh'; }
  };
  $('r-send-home').onclick = async () => {
    const ch = R.chapters[R.chIdx]; if (!ch?.pages.length) { VX.toast('Chưa mở chương nào.'); return; }
    const db = await new Promise((res, rej) => { const r = indexedDB.open('vx_handoff_db', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put({ chapter: ch.name, pages: ch.pages.map(p => ({ name: p.name, blob: p.blob })) }, 'pending'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    location.href = 'index.html?handoff=1';
  };

  let liveStream = null, liveTimer = null, lastSig = '';
  const video = $('lv-video');
  function frameSig(cv) {
    const s = document.createElement('canvas'); s.width = 16; s.height = 16;
    const g = s.getContext('2d'); g.drawImage(cv, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data; let out = '';
    for (let i = 0; i < d.length; i += 16) out += (d[i] >> 4).toString(16);
    return out;
  }
  async function captureAndTrans(onlyChanged) {
    if (!liveStream || !video.videoWidth) return;
    const w = Math.min(1360, video.videoWidth), h = Math.round(video.videoHeight * (w / video.videoWidth));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(video, 0, 0, w, h);
    const sig = frameSig(cv); if (onlyChanged && sig === lastSig) return; lastSig = sig;
    $('lv-status').textContent = '⟳ Đang dịch…';
    try { $('lv-out').value = await quickTranslateBlob(await new Promise(r => cv.toBlob(r, 'image/webp', 0.84)), $('lv-src').value); $('lv-status').textContent = '✓ ' + new Date().toLocaleTimeString('vi-VN'); }
    catch (e) { $('lv-status').textContent = 'Lỗi: ' + e.message; }
  }
  $('lv-start').onclick = async () => {
    try { liveStream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'never' }, audio: false }); video.srcObject = liveStream; $('lv-shot').disabled = false; $('lv-stop').disabled = false; $('lv-status').textContent = 'Đang soi tab.'; liveStream.getVideoTracks()[0].addEventListener('ended', () => $('lv-stop').click()); } catch (_) {}
  };
  $('lv-shot').onclick = () => captureAndTrans(false);
  $('lv-stop').onclick = () => { if (liveStream) liveStream.getTracks().forEach(t => t.stop()); liveStream = null; clearInterval(liveTimer); video.srcObject = null; $('lv-shot').disabled = true; $('lv-stop').disabled = true; $('lv-status').textContent = 'Đã dừng.'; };
  $('lv-auto').onchange = () => { clearInterval(liveTimer); if ($('lv-auto').checked) liveTimer = setInterval(() => captureAndTrans(true), 6000); };
  $('lv-copy').onclick = () => VBS.file.copy($('lv-out').value);

  /* ============================== TABS & WIRING ============================== */
  function updateBadges() {
    const fl = VX.lib.items().filter(x => x.follow !== false).length;
    const nc = (ST.news.news?.length || 0) + (ST.news.upcoming?.length || 0);
    $('rn-count-follow').dataset.n = String(fl); $('rn-count-follow').textContent = fl || '';
    $('rn-count-news').dataset.n = String(nc); $('rn-count-news').textContent = nc || '';
    $('rn-count-history').dataset.n = String(ST.history.length); $('rn-count-history').textContent = ST.history.length || '';
  }
  function renderActive() {
    updateBadges();
    if (ST.tab === 'home') { renderHero(); renderHomeNews(); renderFeed(); }
    else if (ST.tab === 'news') renderFullNews();
    else if (ST.tab === 'following') renderFollowing();
    else if (ST.tab === 'history') renderHistory();
  }
  function switchTab(tab) {
    ST.tab = tab;
    $('rn-tabs').querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    ['home', 'news', 'following', 'history', 'tools'].forEach(t => $('rn-pane-' + t).classList.toggle('on', t === tab));
    renderActive();
  }
  $('rn-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) switchTab(b.dataset.tab); });
  $('rn-type-pills').addEventListener('click', (e) => { const b = e.target.closest('[data-type]'); if (!b) return; ST.filters.type = b.dataset.type; $('rn-type-pills').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); renderFeed(); });
  $('rn-status').onchange = (e) => { ST.filters.status = e.target.value; renderFeed(); };
  $('rn-sort').onchange = (e) => { ST.filters.sort = e.target.value; renderFeed(); };
  $('rn-view-grid').onclick = () => { ST.view = 'grid'; $('rn-view-grid').classList.add('on'); $('rn-view-list').classList.remove('on'); renderFeed(); };
  $('rn-view-list').onclick = () => { ST.view = 'list'; $('rn-view-list').classList.add('on'); $('rn-view-grid').classList.remove('on'); renderFeed(); };
  $('rn-search').oninput = (e) => { ST.filters.search = e.target.value; if (ST.tab !== 'home') switchTab('home'); else renderFeed(); };
  $('rn-live-pill').onclick = () => { loadFeed(0, true); loadNews(true); VX.toast('Đang cập nhật dữ liệu mới nhất 24/24…'); };

  /* ============================== BOOT & 24/24 AUTO-POLL ============================== */
  loadLocal();
  renderNotifs();
  renderActive();
  startHeroTimer();

  loadFeed(0, false);
  loadNews(false);
  // Cập nhật liên tục 24/24 khi người dùng mở tab (mỗi 2 phút lấy feed mới, mỗi 10 phút lấy tin tức mới)
  setInterval(() => { if (document.visibilityState === 'visible') loadFeed(0, false); }, 120000);
  setInterval(() => { if (document.visibilityState === 'visible') loadNews(false); }, 600000);
})();
