/* =============================================================================
 * vb-context.js — Studio Tạo Ngữ Cảnh Truyện Thông Minh v3 (Cloudflare build)
 *  - Nạp Thư mục nhiều cấp / .zip / .cbz / ảnh rời + lọc trang trắng cực nhanh
 *  - Tra cứu tự động thông tin & bảng nhân vật chính chủ (/api/search, /api/series)
 *  - Quét ảnh ĐA LUỒNG song song + tiền mã hoá ảnh song song + checkpoint tiếp tục
 *  - Hiển thị trực quan 8 thẻ chuyên mục + lọc nhanh + đồng bộ thẳng sang Trang chính
 * ========================================================================== */
(function () {
  'use strict';
  const VB = window.VBS;
  if (!VB || !document.getElementById('c-out')) return;
  const $ = VB.$, sleep = VB.sleep;
  const IMG_RE = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
  const CKPT_KEY = 'vx_ctx_checkpoint_v1';

  const GENRES = {
    'Shounen / Hành động': 'Nhịp nhanh, câu ngắn dứt khoát, giữ khí thế chiến đấu; tên chiêu thức giữ nguyên dạng gốc kèm chú thích lần đầu.',
    'Shoujo / Lãng mạn': 'Lời thoại mềm, nhiều sắc thái cảm xúc; xưng hô biến đổi tinh tế theo tiến triển tình cảm.',
    'Seinen / Tâm lý': 'Văn trầm, câu dài hơn, giữ tính đa nghĩa; không đơn giản hoá ẩn dụ.',
    'Josei / Đời thường': 'Giọng trưởng thành, tự nhiên, ít kịch tính hoá.',
    'Hài hước': 'Ưu tiên nhịp punchline; chơi chữ được phép Việt hoá miễn giữ được tiếng cười.',
    'Kinh dị / Giật gân': 'Câu cụt, nhiều khoảng lặng; giữ sự mơ hồ gây sợ, không giải thích thừa.',
    'Isekai / Fantasy': 'Thuật ngữ thế giới quan phải thống nhất; chức danh, cấp bậc lập bảng riêng.',
    'Tu tiên / Võ lâm': 'Từ Hán–Việt vừa phải, trang trọng; xưng hô theo vai vế tông môn / giang hồ.',
    'Học đường': 'Xưng hô theo khối lớp và vai vế câu lạc bộ (tiền bối / hậu bối, anh/chị – em, cậu – tớ).',
    'Thể thao': 'Giữ thuật ngữ chuyên môn; lời hô trong trận ngắn và mạnh.',
    'Bí ẩn / Trinh thám': 'Suy luận chặt chẽ, giữ nguyên manh mối và cách gọi nghi phạm.',
    'Lịch sử / Cổ trang': 'Dùng từ Hán–Việt hợp cảnh, tránh từ hiện đại; xưng hô theo tôn ti tước vị.',
    'Sci-Fi / Hệ thống': 'Khung thông báo, cấp độ, kỹ năng đồng nhất định dạng.',
    'BL': 'Xưng hô nam–nam theo tiến triển quan hệ; giữ sự tinh tế, tránh khuôn mẫu.',
    'GL': 'Xưng hô nữ–nữ theo tiến triển quan hệ; giữ sự tinh tế, tránh khuôn mẫu.',
    'Chữa lành / Iyashikei': 'Nhịp chậm, câu êm, ưu tiên hình ảnh yên bình; không kịch tính hoá.'
  };

  const ANILIST_TO_GENRE = {
    Action: 'Shounen / Hành động', Romance: 'Shoujo / Lãng mạn', Psychological: 'Seinen / Tâm lý',
    Drama: 'Josei / Đời thường', Comedy: 'Hài hước', Horror: 'Kinh dị / Giật gân', Thriller: 'Kinh dị / Giật gân',
    Fantasy: 'Isekai / Fantasy', Sports: 'Thể thao', Mystery: 'Bí ẩn / Trinh thám', 'Sci-Fi': 'Sci-Fi / Hệ thống',
    'Slice of Life': 'Chữa lành / Iyashikei'
  };

  const SECTIONS = [
    'PHẦN 1 — TỔNG QUAN TÁC PHẨM',
    'PHẦN 2 — THỂ LOẠI & ĐỊNH HƯỚNG VĂN PHONG',
    'PHẦN 3 — DANH SÁCH NHÂN VẬT',
    'PHẦN 4 — BẢNG XƯNG HÔ THEO CẶP',
    'PHẦN 5 — THUẬT NGỮ & TÊN RIÊNG',
    'PHẦN 6 — BỐI CẢNH & THẾ GIỚI QUAN',
    'PHẦN 7 — GIỌNG ĐIỆU RIÊNG TỪNG NHÂN VẬT',
    'PHẦN 8 — LƯU Ý DỊCH THUẬT'
  ];

  const S = {
    pages: [], chapters: [], running: false, abort: null,
    base: '', baseName: '', meta: null, viewMode: 'cards'
  };
  VB.context = S;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  function log(msg, cls) {
    const box = $('c-log'); if (!box) return;
    const d = document.createElement('div'); if (cls) d.className = cls;
    d.textContent = `[${new Date().toLocaleTimeString('vi-VN')}] ${msg}`;
    box.appendChild(d); box.scrollTop = box.scrollHeight;
  }
  const setStatus = (t) => { const e = $('c-status'); if (e) e.textContent = t; };
  const setProg = (p) => { const e = $('c-progress'); if (e) e.style.width = Math.max(0, Math.min(100, p)) + '%'; };

  /* ------------------------- Thể loại ------------------------- */
  function renderGenres() {
    const box = $('c-genres'); box.innerHTML = '';
    Object.keys(GENRES).forEach((g) => {
      const l = document.createElement('label'); l.className = 'vbs-chip';
      const i = document.createElement('input'); i.type = 'checkbox'; i.value = g;
      l.append(i, document.createTextNode(g));
      box.appendChild(l);
    });
  }
  const pickedGenres = () => Array.from($('c-genres').querySelectorAll('input:checked')).map((i) => i.value);
  function checkGenresByNames(names) {
    const targets = new Set((names || []).map((n) => ANILIST_TO_GENRE[n] || n));
    $('c-genres').querySelectorAll('input').forEach((inp) => {
      if (targets.has(inp.value)) inp.checked = true;
    });
  }

  /* ------------------------- Nguồn ảnh ------------------------- */
  function rebuildFlatPages() {
    S.pages = [];
    S.chapters.forEach((c) => {
      c.pages.forEach((p, idx) => S.pages.push({
        name: `${c.name}/${p.name}`, chapter: c.name, idxInChap: idx, totalInChap: c.pages.length, blob: p.blob
      }));
    });
  }

  function renderSrc() {
    rebuildFlatPages();
    $('c-clear-src').hidden = !S.pages.length;
    $('c-srcinfo').textContent = S.pages.length
      ? `Đã nạp ${S.pages.length} trang từ ${S.chapters.length} chương/nguồn.`
      : (S.meta ? 'Chưa nạp ảnh — có thể bấm Tạo hồ sơ khung từ dữ liệu chính chủ hoặc nạp thêm ảnh chương.' : 'Chưa nạp ảnh nào.');
    const box = $('c-chaplist'); box.innerHTML = '';
    S.chapters.forEach((c, idx) => {
      const row = document.createElement('div'); row.className = 'vbs-chapter';
      row.innerHTML = `<span class="vbs-chapter-name">${esc(c.name)}</span><span class="vbs-hint">${c.pages.length} trang</span>` +
        `<button type="button" class="vbs-x" data-rm="${idx}" title="Bỏ chương này" style="font-size:13px">✕</button>`;
      box.appendChild(row);
    });
    if (S.pages.length) setStatus('Sẵn sàng phân tích.');
  }

  $('c-chaplist').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b || S.running) return;
    S.chapters.splice(parseInt(b.dataset.rm, 10), 1);
    renderSrc();
  });

  function guessRange() {
    const nums = [];
    S.chapters.forEach((c) => {
      const m = String(c.name).match(/\d{1,4}/g);
      if (m) m.forEach((x) => nums.push(parseInt(x, 10)));
    });
    if (!nums.length) return '';
    const a = Math.min(...nums), b = Math.max(...nums);
    return a === b ? String(a) : `${a}-${b}`;
  }

  async function addZip(file) {
    setStatus(`Đang giải nén ${file.name}…`);
    const chs = await VB.zipToChapters(file);
    if (!chs.length) { setStatus(`${file.name}: không có ảnh.`); return; }
    const stem = file.name.replace(/\.(zip|cbz)$/i, '').replace(/[_-]+/g, ' ').trim();
    chs.forEach((c) => S.chapters.push({ name: c.name === '(gốc)' ? stem : c.name, pages: c.pages }));
    S.chapters.sort((a, b) => VB.coll.compare(a.name, b.name));
    renderSrc();
    if (!$('c-range').value) $('c-range').value = guessRange();
    if (!$('c-series').value) $('c-series').value = stem.replace(/\b(ch(ap(ter)?)?|ep|vol)\.?\s*\d+.*$/i, '').trim() || stem;
    autoMatchBaseFromLib();
  }

  function addLooseOrFolderFiles(fileList) {
    const list = Array.from(fileList || []).filter((f) => /^image\//.test(f.type) || IMG_RE.test(f.name));
    if (!list.length) return;
    const byDir = new Map();
    let rootGuess = '';
    list.forEach((f) => {
      const rel = (f._relPath || f.webkitRelativePath || f.name).replace(/^\/+/, '');
      const parts = rel.split('/').filter(Boolean);
      if (parts.length >= 2 && !rootGuess) rootGuess = parts[0];
      const ch = parts.length <= 1 ? 'Ảnh rời' : (parts.length === 2 ? parts[0] : parts.slice(1, -1).join(' / '));
      if (!byDir.has(ch)) byDir.set(ch, []);
      byDir.get(ch).push({ name: parts[parts.length - 1], blob: f });
    });
    for (const [name, pages] of byDir) {
      pages.sort((a, b) => VB.coll.compare(a.name, b.name));
      S.chapters.push({ name, pages });
    }
    S.chapters.sort((a, b) => VB.coll.compare(a.name, b.name));
    renderSrc();
    if (!$('c-range').value) $('c-range').value = guessRange();
    if (!$('c-series').value && rootGuess) $('c-series').value = rootGuess.replace(/[_-]+/g, ' ').trim();
    autoMatchBaseFromLib();
  }

  // Đọc đệ quy thư mục kéo-thả
  async function readDroppedEntries(dataTransfer) {
    const items = Array.from(dataTransfer.items || []);
    const entries = items.map((it) => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    if (!entries.length || !entries.some((e) => e.isDirectory)) return null;
    const files = [];
    async function walk(entry, prefix) {
      if (entry.isFile) {
        const f = await new Promise((res, rej) => entry.file(res, rej));
        f._relPath = prefix + f.name;
        files.push(f);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        while (true) {
          const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          if (!batch.length) break;
          for (const child of batch) await walk(child, prefix + entry.name + '/');
        }
      }
    }
    for (const e of entries) await walk(e, '');
    return files;
  }

  /* ------------------------- Tra cứu chính chủ ------------------------- */
  function applyMeta(d) {
    S.meta = d;
    const title = (d.title && (d.title.english || d.title.romaji || d.title.native)) || '';
    if (title && !$('c-series').value.trim()) $('c-series').value = title;
    if (d.country === 'KR') $('c-src').value = 'ko';
    else if (d.country === 'CN' || d.country === 'TW') $('c-src').value = 'zh';
    else if (d.country === 'JP') $('c-src').value = 'ja';
    checkGenresByNames(d.genres || []);

    const box = $('c-meta-box');
    box.classList.add('on');
    $('c-meta-cover').src = d.cover || '';
    $('c-meta-cover').hidden = !d.cover;
    const names = [d.title && d.title.romaji, d.title && d.title.english, d.title && d.title.native].filter(Boolean);
    $('c-meta-title').textContent = Array.from(new Set(names)).join(' · ');
    const charLen = (d.characters && d.characters.length) || 0;
    $('c-meta-count').textContent = charLen ? `${charLen} nhân vật chuẩn` : 'Đã nạp thông tin';
    $('c-meta-desc').textContent = d.description || 'Đã gắn thông tin chính chủ để chuẩn hoá tên riêng & giới tính nhân vật.';
    autoMatchBaseFromLib();
    renderSrc();
  }

  async function lookupOfficial(queryOrId) {
    const btn = $('c-lookup'), sug = $('c-suggest');
    btn.disabled = true; btn.textContent = '⟳ Đang dò…';
    sug.innerHTML = '';
    try {
      if (queryOrId && /^(\d+|mal:\d+)$/.test(String(queryOrId))) {
        const r = await fetch('/api/series?id=' + encodeURIComponent(queryOrId) + '&latest=0');
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
        applyMeta(d);
        log(`Đã nạp dữ liệu chính chủ: ${(d.characters || []).length} nhân vật.`, 'ok');
        return;
      }
      const q = String(queryOrId || $('c-series').value || '').trim();
      if (!q) { VB.toast('Hãy nhập tên truyện trước khi tra cứu.'); return; }
      const r = await fetch('/api/search?q=' + encodeURIComponent(q));
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      const items = (d.items || []).slice(0, 6);
      if (!items.length) { VB.toast('Không tìm thấy bộ truyện nào khớp tên này.'); return; }
      if (items.length === 1) { await lookupOfficial(items[0].id); return; }
      sug.innerHTML = items.map((m) => {
        const t = m.title.english || m.title.romaji || m.title.native;
        return `<button type="button" class="vx-chip" data-mid="${esc(m.id)}">+ ${esc(t)}${m.year ? ' (' + m.year + ')' : ''}</button>`;
      }).join('');
      // Tự nạp kết quả khớp đầu tiên để tiết kiệm thao tác, người dùng có thể bấm chip khác để đổi
      await lookupOfficial(items[0].id);
    } catch (e) {
      log('Tra cứu chính chủ lỗi: ' + e.message, 'warn');
      VB.toast('Không tra cứu được: ' + e.message);
    } finally {
      btn.disabled = false; btn.textContent = '🔎 Tra cứu chính chủ';
    }
  }

  $('c-suggest').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mid]');
    if (b) lookupOfficial(b.dataset.mid);
  });
  $('c-meta-clear').onclick = () => { S.meta = null; $('c-meta-box').classList.remove('on'); $('c-suggest').innerHTML = ''; renderSrc(); };

  function buildMetaGroundTruth() {
    if (!S.meta || !$('c-use-meta').checked) return '';
    const d = S.meta;
    const lines = ['[DỮ LIỆU TÁC PHẨM & NHÂN VẬT CHÍNH CHỦ ĐÃ XÁC THỰC — DÙNG ĐỂ CHUẨN HOÁ CHÍNH TẢ TÊN RIÊNG & GIỚI TÍNH]'];
    const titles = [d.title && d.title.romaji, d.title && d.title.english, d.title && d.title.native].filter(Boolean);
    if (titles.length) lines.push('Tên chính thức: ' + Array.from(new Set(titles)).join(' / '));
    if (d.genres && d.genres.length) lines.push('Thể loại gốc: ' + d.genres.join(', '));
    if (d.tags && d.tags.length) lines.push('Chủ đề / bối cảnh: ' + d.tags.join(', '));
    if (d.description) lines.push('Tóm tắt cốt truyện: ' + d.description.slice(0, 900));
    if (d.characters && d.characters.length) {
      lines.push('Bảng nhân vật chuẩn (Tên gốc | Tên chuẩn Romaji/EN | Giới tính | Tuổi | Vai trò | Ghi chú):');
      d.characters.slice(0, 35).forEach((c) => {
        const desc = (c.description || '').replace(/\s+/g, ' ').slice(0, 140);
        lines.push(`- ${c.native || '?'} | ${c.name}${(c.alt && c.alt.length) ? ' (' + c.alt.join(', ') + ')' : ''} | ${c.gender || '?'} | ${c.age || '?'} | ${c.role || ''} | ${desc}`);
      });
    }
    return lines.join('\n');
  }

  /* ------------------------- Kiểm tra trang trắng & lấy mẫu ------------------------- */
  async function isNearBlankPage(blob) {
    try {
      const bm = await createImageBitmap(blob, { resizeWidth: 28, resizeHeight: 28, resizeQuality: 'low' });
      const cv = document.createElement('canvas'); cv.width = 28; cv.height = 28;
      const g = cv.getContext('2d'); g.drawImage(bm, 0, 0, 28, 28);
      if (bm.close) bm.close();
      const d = g.getImageData(0, 0, 28, 28).data;
      let sum = 0, sum2 = 0; const n = 28 * 28;
      for (let i = 0; i < d.length; i += 4) {
        const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        sum += y; sum2 += y * y;
      }
      const mean = sum / n;
      const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      return std < 5.5; // trang gần như đồng màu hoàn toàn (trắng/đen)
    } catch (_) { return false; }
  }

  async function selectCandidatePages(mode) {
    if (mode === 'all') return S.pages.slice();
    let pool = S.pages.slice();
    if (mode === 'spread') {
      // Mỗi chương giữ tối đa ~50% trang phân bố đầu (40%), giữa (30%), cuối (30%) để bắt hết nhân vật mới & cao trào
      const out = [];
      S.chapters.forEach((c) => {
        const n = c.pages.length;
        if (n <= 10) {
          c.pages.forEach((p) => out.push({ name: `${c.name}/${p.name}`, blob: p.blob }));
          return;
        }
        const pickIdx = new Set();
        const head = Math.min(5, Math.ceil(n * 0.22));
        const tail = Math.min(4, Math.ceil(n * 0.16));
        for (let i = 0; i < head; i++) pickIdx.add(i);
        for (let i = n - tail; i < n; i++) pickIdx.add(i);
        const midTarget = Math.max(3, Math.ceil(n * 0.18));
        const span = Math.max(1, (n - head - tail) / midTarget);
        for (let k = 0; k < midTarget; k++) pickIdx.add(Math.min(n - 1, Math.floor(head + k * span)));
        Array.from(pickIdx).sort((a, b) => a - b).forEach((i) => out.push({ name: `${c.name}/${c.pages[i].name}`, blob: c.pages[i].blob }));
      });
      pool = out;
    }
    // Quét song song lọc trang trắng
    const flags = await Promise.all(pool.map((p) => isNearBlankPage(p.blob)));
    const kept = pool.filter((_, idx) => !flags[idx]);
    const skipped = pool.length - kept.length;
    if (skipped > 0) log(`Đã tự bỏ qua ${skipped} trang trắng/đệm cục bộ trong tích tắc.`, 'ok');
    return kept.length ? kept : pool;
  }

  /* ------------------------- Bộ prompt chuyên sâu v4 (Chi tiết cao · Đa tầng) ------------------------- */
  const LANG = { ja: 'tiếng Nhật', ko: 'tiếng Hàn', zh: 'tiếng Trung', en: 'tiếng Anh' };

  function genreBlock() {
    const picked = pickedGenres();
    const extra = $('c-genre-extra').value.trim();
    const lines = [];
    if (picked.length) {
      lines.push('Thể loại người dùng chỉ định: ' + picked.join(', '));
      picked.forEach((g) => lines.push(`  • ${g}: ${GENRES[g]}`));
    }
    if ($('c-genre-auto').checked) lines.push('Tự nhận diện bổ sung thể loại phụ / sắc thái thực tế từ nét vẽ, bố cục và nhịp thoại (kèm dẫn chứng ngắn).');
    if (extra) lines.push('Hiến pháp văn phong & quy tắc xưng hô ưu tiên: ' + extra);
    return lines.join('\n');
  }

  /** Rút trích nhanh các tên nhân vật, cặp xưng hô & thuật ngữ đã chốt trong bản nền để các luồng quét lô mới bám sát nhất quán */
  function extractBaseAnchors(baseText, maxChars) {
    if (!baseText) return '';
    const lim = maxChars || 4500;
    const picked = [];
    let total = 0;
    String(baseText).split('\n').forEach((raw) => {
      if (total >= lim) return;
      const line = raw.trim();
      if (!line || line.length < 5 || line.length > 240) return;
      if (/→|->|\|/.test(line) && !/^[-=]{3,}/.test(line)) {
        picked.push(line);
        total += line.length + 1;
      }
    });
    return picked.length
      ? '[MỎ NEO ĐÃ CHỐT TỪ HỒ SƠ NỀN — BẮT BUỘC GIỮ ĐỒNG NHẤT TÊN & XƯNG HÔ]\n' + picked.join('\n')
      : '';
  }

  function extractPrompt(o) {
    const outLang = o.dst === 'en' ? 'tiếng Anh (English)' : 'tiếng Việt';
    const p = [];
    p.push(`Bạn là Tổng đạo diễn bản địa hoá truyện tranh (Senior Manga Localization Director). Bạn ĐANG QUAN SÁT TRỰC TIẾP ${o.count} trang truyện gốc bằng ${LANG[o.src] || o.src} (Lô ${o.batch}/${o.total}: từ trang "${o.firstPage}" đến "${o.lastPage}").`);
    p.push(`Nhiệm vụ: Giải phẫu KỸ LƯỠNG từng khung tranh + từng bóng thoại/khung dẫn chuyện/chữ nền để thu thập dữ liệu THÔ CỰC KỲ CHI TIẾT bằng ${outLang} phục vụ xây dựng Hồ sơ Ngữ cảnh (Translation Bible) 8 phần. KHÔNG dịch chép lại toàn bộ trang, nhưng PHẢI trích đầy đủ mọi chi tiết nhân vật, mặt chữ gốc, đại từ, kính ngữ, quan hệ xưng hô 2 chiều, thuật ngữ và diễn biến (thà ghi dư chi tiết còn hơn bỏ sót).`);
    p.push('');
    p.push('PHƯƠNG PHÁP PHÂN TÍCH KÉP (HÌNH ẢNH × VĂN BẢN GỐC):');
    p.push('1. TỪ HÌNH ẢNH: Quan sát hướng đuôi bóng thoại, hướng mắt nhìn, khoảng cách đứng, tư thế cúi đầu/ngẩng mặt, đồng phục/phù hiệu/vũ khí, độ tuổi ước lượng, giới tính, kiểu/màu tóc, vết sẹo/phụ kiện đặc trưng và sắc thái biểu cảm để xác định CHÍNH XÁC ai đang nói với ai — kể cả các khung không gọi tên.');
    p.push('2. TỪ VĂN BẢN GỐC: Ghi lại CHỮ GỐC chính xác (kanji/kana + furigana nếu thấy, hangul, hanzi) của mọi tên riêng, chức danh, thuật ngữ, đại từ tự xưng (俺/僕/私/あたし/わし/拙者/自分/ウチ, 나/저/내, 我/吾/本座/老夫/朕…), đại từ/kính ngữ gọi đối phương (お前/君/貴様/あんた/てめぇ/-さん/-くん/-ちゃん/-様/-先輩/-先生/-殿, -님/-씨/-형/-오빠/-누나/-언니/-선배, sư huynh/tiền bối/đạo hữu…) và trợ từ cuối câu (~だぜ/~わ/~っす/~ですわ/~じゃ/~なのだ/~거든/~요…).');
    p.push('3. MA TRẬN 2 CHIỀU: Mọi cặp giao tiếp A và B PHẢI tách riêng 2 dòng độc lập `A → B` và `B → A` (vì cấp trên nói với cấp dưới khác hẳn chiều ngược lại), kèm cả cách A nhắc tới C khi nói với B (ngôi thứ 3).');
    if (o.metaTruth) { p.push(''); p.push(o.metaTruth); }
    if (o.knownAnchors) { p.push(''); p.push(o.knownAnchors); }
    if (o.genres) { p.push(''); p.push('ĐỊNH HƯỚNG THỂ LOẠI & GIỌNG DỊCH:'); p.push(o.genres); }
    if (o.notes) { p.push(''); p.push('YÊU CẦU ĐẶC BIỆT CỦA NGƯỜI DÙNG:'); p.push(o.notes); }
    p.push('');
    p.push('Xuất ĐẦY ĐỦ 7 khối dữ liệu theo đúng cấu trúc dưới đây (chỉ ghi "(không xuất hiện ở lô này)" nếu hoàn toàn trống):');
    p.push('');
    p.push('[1. HỒ SƠ NHÂN VẬT CHI TIẾT]');
    p.push('Mỗi nhân vật 1 mục chi tiết:');
    p.push('- Chữ gốc [Phiên âm/Furigana] → Tên chuẩn bản dịch | Cấp độ (Chính / Phụ quan trọng / Phụ) | Giới tính | Tuổi/Vẻ ngoài | Vai trò, phe phái, chức vụ');
    p.push('  + Nhận dạng hình ảnh: kiểu & màu tóc, mắt, trang phục/đồng phục, phụ kiện/vết sẹo/dáng điệu đặc trưng (để nhìn khung tranh nhận ra ngay)');
    p.push('  + Tính cách & động cơ thể hiện qua hành động/biểu cảm trong lô này');
    p.push('  + Tự xưng gốc → Đại từ tự xưng tiếng Việt (khi bình thường / khi độc thoại nội tâm / khi tức giận hoặc trang trọng)');
    p.push('  + Xuất hiện tại: (ghi tên trang)');
    p.push('');
    p.push('[2. MA TRẬN XƯNG HÔ 2 CHIỀU & NGÔI THỨ BA]');
    p.push('- A → B | Tự xưng: "…" | Gọi B: "…" | Cách gọi tên/danh xưng B: "…" | Cách nhắc tới B với người thứ 3: "…" | Quan hệ & khoảng cách xã hội | Căn cứ (từ gốc + kính ngữ + cử chỉ/ánh mắt trên tranh) | Biến thể khi đổi cảm xúc (nếu có)');
    p.push('- B → A | (ghi đầy đủ chiều ngược lại)');
    p.push('');
    p.push('[3. TỪ ĐIỂN THUẬT NGỮ, CHIÊU THỨC & TÊN RIÊNG]');
    p.push('- Chữ gốc [Phiên âm / Hán–Việt] → Bản dịch đề xuất | Phân loại (Tổ chức / Địa danh / Hệ thống–Chiêu thức / Chức danh / Vật phẩm / Khái niệm) | Giải nghĩa chính xác trong ngữ cảnh truyện | Biến thể dễ dịch lệch cần tránh');
    p.push('');
    p.push('[4. BỐI CẢNH, THẾ GIỚI QUAN & CẤU TRÚC XÃ HỘI]');
    p.push('- Thời đại, không gian/địa điểm, quy luật thế giới/hệ thống sức mạnh, tôn ti trật tự/lễ nghi xã hội ảnh hưởng trực tiếp tới lời thoại.');
    p.push('');
    p.push('[5. VÂN TAY GIỌNG ĐIỆU & BẢNG TRA MẶT CHỮ GỐC / SFX]');
    p.push('- Khẩu khí từng nhân vật: độ dài câu, nhịp nói, mức lịch sự/thô ráp, trợ từ/khẩu ngữ cửa miệng, kiểu cười/thán từ, kèm 1 câu thoại mẫu ngắn trích & chuyển ngữ đúng chất nhân vật.');
    p.push('- Cụm chữ gốc đặc trưng / kính ngữ / SFX nổi bật: `Chữ gốc [phiên âm] → Cách dịch/phiên âm tiếng Việt chuẩn`.');
    p.push('');
    p.push('[6. DÒNG THỜI GIAN SỰ KIỆN & BIẾN ĐỘNG QUAN HỆ]');
    p.push('- Tóm tắt chi tiết diễn biến theo trình tự trang trong lô này (ghi rõ mốc chương/trang), các manh mối/bí mật được tiết lộ, và bất kỳ bước ngoặt tâm lý/quan hệ nào.');
    p.push('');
    p.push('[7. NGÔI KỂ DẪN CHUYỆN & BẪY DỊCH THUẬT]');
    p.push('- Xác định khung dẫn chuyện (narration box / chữ nổi ngoài bóng) là lời người kể ngôi thứ 3 khách quan hay hồi tưởng ngôi thứ 1 của nhân vật nào (tự xưng là gì).');
    p.push('- Cảnh báo chơi chữ, ẩn dụ, từ đa nghĩa, câu bỏ lửng chủ ngữ, hoặc cặp kanji/tên nhân vật dễ nhìn nhầm mặt chữ.');
    return p.join('\n');
  }

  function condenseGroupPrompt(groupNo, totalGroups, rawGroupText, dst) {
    const outLang = dst === 'en' ? 'English' : 'tiếng Việt';
    return [
      `Bạn là Biên tập viên hợp nhất dữ liệu Hồ sơ Ngữ cảnh (Nhóm lô ${groupNo}/${totalGroups}).`,
      'Nhiệm vụ: GỘP KHÔNG MẤT DỮ LIỆU toàn bộ các lô phân tích dưới đây thành một bản tổng hợp trung gian cực kỳ chi tiết theo đúng 7 mục (`[1. HỒ SƠ NHÂN VẬT CHI TIẾT]` → `[7. NGÔI KỂ DẪN CHUYỆN & BẪY DỊCH THUẬT]`).',
      'QUY TẮC TUYỆT ĐỐI:',
      '- KHÔNG ĐƯỢC LƯỢC BỎ bất kỳ nhân vật nào (kể cả nhân vật phụ), cặp xưng hô A → B / B → A nào, chữ gốc, thuật ngữ, SFX hay mốc sự kiện nào.',
      '- Chỉ gộp các dòng trùng lặp của cùng 1 nhân vật/thuật ngữ lại với nhau để thông tin dày và đầy đủ hơn (giữ toàn bộ đặc điểm ngoại hình, tự xưng gốc, câu mẫu, mốc trang/chương).',
      `- Viết bằng ${outLang}, văn bản thuần, không bọc trong \`\`\`.`,
      '',
      rawGroupText
    ].join('\n');
  }

  function mergePrompt(o) {
    const outLang = o.dst === 'en' ? 'tiếng Anh (English)' : 'tiếng Việt';
    const p = [];
    p.push('Bạn là Tổng Biên Tập tối cao phụ trách xây dựng HỒ SƠ NGỮ CẢNH TOÀN DIỆN (Master Translation Bible 8 Phần) cho nhóm dịch truyện tranh chuyên nghiệp.');
    p.push('Mục tiêu: Tạo ra một bản Hồ sơ Ngữ cảnh CHUYÊN SÂU, CHI TIẾT ĐẾN TỪNG MẶT CHỮ GỐC, NGOẠI HÌNH NHẬN DẠNG, MA TRẬN XƯNG HÔ 2 CHIỀU VÀ VÂN TAY KHẨU KHÍ để bất kỳ dịch giả hay AI dịch thuật nào đọc vào cũng dịch đúng 100% tên riêng, xưng hô và giọng nhân vật qua hàng trăm chương.');
    p.push('');
    p.push('NGUYÊN TẮC BẤT KHẢ XÂM PHẠM:');
    p.push('1. BẢO TOÀN & CỘNG DỒN 100%: Nếu có HỒ SƠ NỀN CŨ, tuyệt đối KHÔNG xoá, KHÔNG rút gọn, KHÔNG làm mất bất kỳ nhân vật, cặp xưng hô, thuật ngữ, mốc cốt truyện hay quy ước nào đã có. Chỉ làm giàu thêm và bổ sung dữ kiện mới.');
    p.push('2. THEO DÕI TIẾN TRIỂN QUAN HỆ: Nếu quan hệ/xưng hô thay đổi ở chương mới (VD: từ xa lạ chuyển sang thân thiết, hoặc phản bội/tức giận), GIỮ NGUYÊN quy tắc cũ và ghi thêm nhánh `[CẬP NHẬT ' + o.rangeLabel + ']` kèm điều kiện/mốc chương chuyển đổi.');
    p.push('3. QUY TẮC VÀNG VỀ CHỮ GỐC: Mọi tên nhân vật, thuật ngữ, địa danh, tổ chức, chiêu thức, kính ngữ đều PHẢI ghi kèm CHỮ GỐC đứng trước theo mẫu: `Chữ gốc [Phiên âm] → Bản dịch chuẩn` (nếu có dữ liệu chính chủ, ưu tiên tuyệt đối chính tả tên chuẩn và giới tính chính chủ).');
    p.push('4. ĐỘ CHI TIẾT TỐI ĐA: Viết đầy đủ, rõ ràng, có phân nhóm mạch lạc; tuyệt đối KHÔNG viết tóm lược sơ sài vài dòng cho qua chuyện. Nếu đang cộng dồn vào hồ sơ cũ, gắn nhãn `[MỚI ' + o.rangeLabel + ']` cho mục mới phát sinh.');
    p.push('');
    p.push('BẮT BUỘC XUẤT ĐÚNG 8 TIÊU ĐỀ LỚN DƯỚI ĐÂY (giữ nguyên chính xác từng chữ tiêu đề, không bọc toàn bài trong ```):');
    SECTIONS.forEach((s) => p.push(s));
    p.push('');
    p.push('YÊU CẦU CHI TIẾT BẮT BUỘC CHO TỪNG PHẦN:');
    p.push('');
    p.push('• PHẦN 1 — TỔNG QUAN TÁC PHẨM:');
    p.push('  - Thông tin định danh: Tên gốc | Phiên âm/Tên tiếng Anh | Tên tiếng Việt thống nhất | Quốc gia/Tác giả (nếu biết) | Phạm vi chương đã quét.');
    p.push('  - Tiền đề cốt truyện, mâu thuẫn trung tâm, bầu không khí chủ đạo và ngôi kể của khung dẫn chuyện (narration box là người kể ngôi thứ 3 hay lời hồi tưởng ngôi thứ 1 của ai, tự xưng gì).');
    p.push('  - DÒNG THỜI GIAN DIỄN BIẾN TÍCH LUỸ THEO CHƯƠNG: Tóm tắt mạch sự kiện, nút thắt và biến chuyển quan hệ theo trình tự từng chương/nhóm trang đã quét.');
    p.push('');
    p.push('• PHẦN 2 — THỂ LOẠI & ĐỊNH HƯỚNG VĂN PHONG:');
    p.push('  - Phân tích thể loại chính & thể loại phụ: chỉ rõ nhịp câu, độ dài câu theo kích thước bóng thoại, tỷ lệ từ thuần Việt vs Hán–Việt, độ đời thường/trang trọng.');
    p.push('  - Phân tách rõ 3 thanh điệu: (a) Bóng thoại thường, (b) Bóng suy nghĩ/độc thoại nội tâm, (c) Khung chữ dẫn chuyện vuông / chữ nổi trên nền tranh.');
    p.push('  - Chốt 8–12 "LUẬT VĂN PHONG CỐT LÕI CỦA BỘ TRUYỆN NÀY" (những từ/cấu trúc nên dùng và cấm kỵ).');
    p.push('');
    p.push('• PHẦN 3 — DANH SÁCH NHÂN VẬT:');
    p.push('  - Phân thành các nhóm `[A. NHÂN VẬT CHÍNH]`, `[B. NHÂN VẬT PHỤ QUAN TRỌNG]`, `[C. NHÂN VẬT PHỤ / QUẦN CHÚNG]`.');
    p.push('  - Với mỗi nhân vật chính & phụ quan trọng, trình bày đầy đủ:');
    p.push('    `Chữ gốc [Phiên âm] | Tên chuẩn bản dịch | Giới tính | Tuổi/Vẻ ngoài | Vai trò, chức vụ, phe phái | Đặc điểm nhận dạng trên tranh (kiểu/màu tóc, mắt, trang phục/phù hiệu, vết sẹo/phụ kiện, dáng vẻ)`');
    p.push('    + Biệt danh / danh hiệu / cách gọi tắt (kèm chữ gốc).');
    p.push('    + Tính cách cốt lõi, động cơ, mối liên hệ chính & mốc xuất hiện.');
    p.push('    + Đại từ tự xưng gốc → Đại từ tự xưng tiếng Việt mặc định (khi giao tiếp thường / khi độc thoại nội tâm / khi nổi giận hoặc nghi thức).');
    p.push('');
    p.push('• PHẦN 4 — BẢNG XƯNG HÔ THEO CẶP:');
    p.push('  - BẮT BUỘC ghi đủ HAI CHIỀU RIÊNG BIỆT (`A → B` và `B → A`) cho mọi cặp nhân vật có tương tác:');
    p.push('    `A → B | Tự xưng: … | Gọi B: … | Cách gọi tên/danh xưng: … | Nhắc tới B với người thứ 3: … | Quan hệ & sắc thái | Căn cứ gốc (đại từ + kính ngữ + cử chỉ trên tranh) | Điều kiện đổi cặp (khi tức giận / trước đám đông / thân mật riêng tư)`');
    p.push('  - Kèm mục `[QUY TẮC XƯNG HÔ MẶC ĐỊNH]` cho từng nhân vật chính khi gặp người lạ, lớn tuổi hơn, nhỏ tuổi hơn, cấp trên, đám đông.');
    p.push('');
    p.push('• PHẦN 5 — THUẬT NGỮ & TÊN RIÊNG:');
    p.push('  - Phân nhóm rõ ràng: (1) Tổ chức & Phe phái, (2) Địa danh & Kiến trúc, (3) Hệ thống sức mạnh / Kỹ năng / Chiêu thức, (4) Chức danh & Cấp bậc, (5) Vật phẩm & Khái niệm đặc thù.');
    p.push('  - Định dạng từng dòng: `Chữ gốc [Phiên âm / Hán–Việt] | Phân loại | Cách dịch thống nhất | Giải nghĩa & quy chú (kèm biến thể cấm dùng)`.');
    p.push('');
    p.push('• PHẦN 6 — BỐI CẢNH & THẾ GIỚI QUAN:');
    p.push('  - Bối cảnh thời đại, địa lý, cơ chế vận hành thế giới/phép thuật/công nghệ, cấu trúc quyền lực – giai cấp – văn hoá xã hội và ảnh hưởng của chúng lên nghi thức giao tiếp.');
    p.push('');
    p.push('• PHẦN 7 — GIỌNG ĐIỆU RIÊNG TỪNG NHÂN VẬT:');
    p.push('  - `[7A. VÂN TAY KHẨU KHÍ TỪNG NHÂN VẬT]`: Mô tả sâu nhịp câu, mức lịch sự/cộc lốc/mỉa mai, tật ngôn ngữ, câu cửa miệng, trợ từ cuối câu, tiếng cười/thán từ của từng nhân vật — KÈM 1–2 câu thoại mẫu đúng giọng để dịch giả phân biệt ngay ai đang nói.');
    p.push('  - `[7B. BẢNG TRA NHANH MẶT CHỮ GỐC, KÍNH NGỮ & SFX]`: Danh sách cụm từ gốc hay lặp, quy tắc chuyển kính ngữ gốc sang tiếng Việt, và bảng SFX đặc trưng (`Chữ gốc → SFX tiếng Việt`).');
    p.push('');
    p.push('• PHẦN 8 — LƯU Ý DỊCH THUẬT:');
    p.push('  - Các cặp chữ gốc/tên nhân vật dễ nhìn nhầm mặt chữ; các bẫy từ đa nghĩa, chơi chữ, ẩn dụ văn hoá xuất hiện trong truyện và phương án xử lý.');
    p.push('  - Quy ước trình bày thống nhất: dấu câu (`…`, `!?`, `—`), xử lý dấu ngân giọng `〜`, viết hoa danh từ riêng, số đếm/đơn vị, và checklist soát lỗi trước khi xuất bản.');
    p.push('');
    p.push(`Ngôn ngữ trình bày toàn bộ hồ sơ: ${outLang} chuẩn xác, sắc sảo, rõ ràng.`);
    p.push('');
    if (o.metaTruth) { p.push(o.metaTruth); p.push(''); }
    if (o.base) { p.push('===== HỒ SƠ NỀN CŨ (BẤT KHẢ XÂM PHẠM — PHẢI BẢO TOÀN 100% MỌI DỮ KIỆN) ====='); p.push(o.base); p.push('===== HẾT HỒ SƠ NỀN CŨ ====='); p.push(''); }
    if (o.fresh) { p.push('===== DỮ LIỆU PHÂN TÍCH MỚI TỪ CÁC LÔ TRANG TRUYỆN ====='); p.push(o.fresh); p.push('===== HẾT DỮ LIỆU PHÂN TÍCH MỚI ====='); }
    if (o.genres) { p.push(''); p.push('ĐỊNH HƯỚNG THỂ LOẠI & VĂN PHONG:'); p.push(o.genres); }
    if (o.notes) { p.push(''); p.push('YÊU CẦU RIÊNG CỦA NGƯỜI DÙNG:'); p.push(o.notes); }
    if (o.series) { p.push(''); p.push('Tác phẩm: ' + o.series + ' (' + o.rangeLabel + ')'); }
    return p.join('\n');
  }

  /* ------------------------- Hiển thị 8 thẻ & chỉ số chất lượng ------------------------- */
  function parseSections(text) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    const idxs = [];
    SECTIONS.forEach((title, i) => {
      const re = new RegExp(`^\\s*(?:#+\\s*)?PHẦN\\s*${i + 1}\\s*[—–\\-:.].*$`, 'im');
      const m = re.exec(clean);
      if (m) idxs.push({ i, title, pos: m.index, headEnd: m.index + m[0].length });
    });
    idxs.sort((a, b) => a.pos - b.pos);
    if (!idxs.length) return [{ title: 'NỘI DUNG HỒ SƠ NGỮ CẢNH', body: clean }];
    return idxs.map((it, k) => ({
      title: it.title,
      body: clean.slice(it.headEnd, k + 1 < idxs.length ? idxs[k + 1].pos : clean.length).trim()
    }));
  }

  function renderOutputInspector() {
    const text = $('c-out').value.trim();
    const cardsBox = $('c-cards'), metricsBox = $('c-metrics');
    const q = ($('c-sec-filter').value || '').trim().toLowerCase();
    if (!text) {
      cardsBox.innerHTML = '<div class="vbs-hint" style="padding:10px 2px">Chưa có hồ sơ ngữ cảnh ở khung hiển thị. Hãy nạp ảnh chương truyện (hoặc Tra cứu chính chủ / Chọn file nền rồi bấm <b>👁 Xem ở mục 5</b>) và bấm ▶ Tạo hồ sơ ngữ cảnh 8 phần.</div>';
      metricsBox.innerHTML = '';
      return;
    }
    const secs = parseSections(text);
    const getSec = (prefix) => (secs.find((s) => s.title.startsWith(prefix)) || {}).body || '';
    const charLines = getSec('PHẦN 3').split('\n').filter((l) => /\||→/.test(l)).length;
    const pairLines = getSec('PHẦN 4').split('\n').filter((l) => /→|->/.test(l)).length;
    const termLines = getSec('PHẦN 5').split('\n').filter((l) => /\||→/.test(l)).length;
    const ok8 = secs.length >= 8;

    metricsBox.innerHTML =
      `<span class="vx-chip ${ok8 ? 'ok' : 'warn'}">${ok8 ? '8/8 phần chuẩn' : secs.length + ' phần'}</span>` +
      `<span class="vx-chip">👤 ~${charLines} mục nhân vật</span>` +
      `<span class="vx-chip">💬 ~${pairLines} chiều xưng hô</span>` +
      `<span class="vx-chip">📖 ~${termLines} thuật ngữ</span>` +
      `<span class="vx-chip">${text.length.toLocaleString('vi-VN')} ký tự</span>`;

    cardsBox.innerHTML = secs.map((s) => {
      let body = s.body || '( trống )';
      if (q) {
        const matched = body.split('\n').filter((line) => line.toLowerCase().includes(q));
        if (!matched.length && !s.title.toLowerCase().includes(q)) return '';
        if (matched.length) body = matched.join('\n');
      }
      return `<article class="vxc-sec-card"><h3>${esc(s.title)}</h3><pre>${esc(body)}</pre></article>`;
    }).filter(Boolean).join('') || '<div class="vbs-hint">Không có dòng nào khớp từ khoá lọc.</div>';
  }

  function setViewMode(mode) {
    S.viewMode = mode;
    document.querySelectorAll('#c-view-mode button').forEach((b) => b.classList.toggle('on', b.dataset.view === mode));
    $('c-cards').style.display = mode === 'cards' ? 'grid' : 'none';
    $('c-sec-filter').style.display = mode === 'cards' ? '' : 'none';
    $('c-out').style.display = mode === 'raw' ? '' : 'none';
    if (mode === 'cards') renderOutputInspector();
  }
  $('c-view-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b) setViewMode(b.dataset.view);
  });
  $('c-sec-filter').addEventListener('input', renderOutputInspector);
  $('c-out').addEventListener('input', () => { if (S.viewMode === 'cards') renderOutputInspector(); });

  /* ------------------------- Đồng bộ sang Trang chính & Dịch hàng loạt ------------------------- */
  function syncToMainTranslator(text, seriesName, rangeLabel) {
    VB.ctx.set(text);
    try {
      const raw = JSON.parse(localStorage.getItem('visionbox_ext_v1') || '{}');
      raw.context = raw.context || { enabled: true, applyToOcr: false, files: [] };
      raw.context.enabled = true;
      if (seriesName) raw.context.title = seriesName;
      raw.context.files = Array.isArray(raw.context.files) ? raw.context.files : [];
      const tag = 'Hồ sơ Studio hiện hành';
      const label = seriesName ? `${tag} — ${seriesName}${rangeLabel ? ' (' + rangeLabel + ')' : ''}` : tag;
      const idx = raw.context.files.findIndex((f) => f && String(f.name || '').startsWith(tag));
      const entry = { name: label, size: text.length, enabled: true, text };
      if (idx >= 0) raw.context.files[idx] = entry;
      else raw.context.files.unshift(entry);
      localStorage.setItem('visionbox_ext_v1', JSON.stringify(raw));
    } catch (e) { console.warn('[Studio] đồng bộ sang trang chính lỗi:', e); }
  }

  /* ------------------------- Checkpoint ------------------------- */
  function readCkpt() { try { return JSON.parse(sessionStorage.getItem(CKPT_KEY) || 'null'); } catch (_) { return null; } }
  function saveCkpt(obj) { try { sessionStorage.setItem(CKPT_KEY, JSON.stringify(obj)); } catch (_) {} updateResumeBtn(); }
  function clearCkpt() { try { sessionStorage.removeItem(CKPT_KEY); } catch (_) {} updateResumeBtn(); }
  function updateResumeBtn() {
    const ck = readCkpt();
    const btn = $('c-resume');
    if (!btn) return;
    btn.hidden = !(ck && ck.sig && ck.results && Object.keys(ck.results).length && S.pages.length);
  }

  /* ------------------------- Chạy phân tích song song & tổng hợp đa tầng ------------------------- */
  async function run(useResume) {
    if (S.running) return;
    const metaTruth = buildMetaGroundTruth();
    const hasBaseOnly = !!(S.base && $('c-accum').checked);
    if (!S.pages.length && !metaTruth && !hasBaseOnly) {
      alert('Hãy nạp ảnh chương truyện, bấm "🔎 Tra cứu chính chủ" ở mục 2, hoặc chọn file ngữ cảnh nền ở mục 3 trước.');
      return;
    }
    if (!VB.keys.load().length) { VB.keyModal(); return; }
    VB.keys.reset();

    const cfg = {
      model: $('c-model').value,
      src: $('c-src').value,
      dst: $('c-dst').value,
      conc: Math.max(1, Math.min(8, parseInt($('c-conc').value, 10) || 3)),
      size: Math.max(2, Math.min(14, parseInt($('c-batchsize').value, 10) || 8)),
      sample: $('c-sample').value,
      maxB: Math.max(0, parseInt($('c-maxbatch').value, 10) || 0),
      delay: Math.max(0, parseInt($('c-delay').value, 10) || 0),
      width: Math.max(600, parseInt($('c-width').value, 10) || 1200),
      accum: $('c-accum').checked,
      autoApply: $('c-autoapply').checked
    };
    const series = $('c-series').value.trim()
      || (S.meta && (S.meta.title.english || S.meta.title.romaji))
      || (S.baseName ? S.baseName.replace(/\.(txt|md|docx|json|csv)$/i, '') : '')
      || 'Tác phẩm';
    const range = $('c-range').value.trim() || guessRange() || 'mới';
    const genres = genreBlock(), notes = $('c-notes').value.trim();
    const base = cfg.accum ? (S.base || '') : '';
    const knownAnchors = base ? extractBaseAnchors(base, 4500) : '';

    S.running = true; S.abort = new AbortController();
    $('c-start').disabled = true; $('c-resume').hidden = true; $('c-stop').disabled = false;
    setProg(2);
    const t0 = performance.now();

    try {
      try { await VB.models.discover(); } catch (e) { log('Không làm mới được danh sách model: ' + e.message, 'warn'); }

      const resultsByBatch = {};
      let batches = [];

      if (S.pages.length) {
        setStatus('Đang lọc & chọn trang thông minh…');
        const pages = await selectCandidatePages(cfg.sample);
        for (let i = 0; i < pages.length; i += cfg.size) batches.push(pages.slice(i, i + cfg.size));
        if (cfg.maxB && batches.length > cfg.maxB) {
          const step = batches.length / cfg.maxB, picked = [];
          for (let i = 0; i < cfg.maxB; i++) picked.push(batches[Math.floor(i * step)]);
          batches = picked;
          log(`Giới hạn ${cfg.maxB} lô — lấy mẫu rải đều toàn bộ truyện.`, 'warn');
        }

        const sig = `v4|${series}|${pages.length}|${cfg.size}|${cfg.sample}`;
        const ck = useResume ? readCkpt() : null;
        if (ck && ck.sig === sig && ck.results) {
          Object.assign(resultsByBatch, ck.results);
          log(`Khôi phục ${Object.keys(resultsByBatch).length}/${batches.length} lô đã quét trước đó.`, 'ok');
        } else {
          clearCkpt();
        }

        const workerCount = Math.min(cfg.conc, batches.length);
        log(`Bắt đầu phân tích chuyên sâu: ${pages.length} trang → ${batches.length} lô · ${workerCount} luồng · model ${cfg.model}`);

        let cursor = 0, finished = Object.keys(resultsByBatch).length, fatalErr = null;

        async function worker(wid) {
          if (wid > 0) await sleep(wid * 150, S.abort.signal);
          while (!S.abort.signal.aborted && !fatalErr) {
            const idx = cursor++;
            if (idx >= batches.length) break;
            if (resultsByBatch[idx]) continue;
            const b = batches[idx];
            setStatus(`Đang giải phẫu trang truyện: xong ${finished}/${batches.length} lô (đang quét lô #${idx + 1})…`);
            try {
              const encoded = await Promise.all(b.map((p) => VB.img.parts(p.blob, cfg.width, false)));
              const parts = [{
                text: extractPrompt({
                  count: b.length, batch: idx + 1, total: batches.length,
                  firstPage: b[0].name, lastPage: b[b.length - 1].name,
                  src: cfg.src, dst: cfg.dst, genres, notes, metaTruth, knownAnchors
                })
              }];
              encoded.forEach((arr) => parts.push({ inline_data: { mime_type: arr.mime || 'image/webp', data: arr[0] } }));

              const r = await VB.gemini.call(cfg.model, parts, {
                signal: S.abort.signal, maxTokens: 8192, temperature: 0.2, fast: true, timeoutMs: 85000,
                onNote: (m) => log(`[Lô ${idx + 1}] ${m}`, 'warn')
              });
              resultsByBatch[idx] = `----- LÔ ${idx + 1} (${b[0].name} → ${b[b.length - 1].name}) -----\n${r.text}`;
              finished++;
              saveCkpt({ sig, results: resultsByBatch });
              setProg(5 + (finished / batches.length) * 74);
              log(`✓ Lô ${idx + 1}/${batches.length} hoàn tất (${r.text.length.toLocaleString('vi-VN')} ký tự · ${r.model})`, 'ok');
            } catch (e) {
              const msg = String(e.message || e);
              if (S.abort.signal.aborted || msg.includes('Đã dừng')) break;
              log(`✘ Lô ${idx + 1} lỗi: ${msg}`, 'bad');
              if (/Không còn API key|Key không hợp lệ/.test(msg)) { fatalErr = msg; break; }
            }
            if (cfg.delay && !S.abort.signal.aborted && cursor < batches.length) await sleep(cfg.delay, S.abort.signal);
          }
        }

        await Promise.all(Array.from({ length: workerCount }, (_, w) => worker(w)));
        if (fatalErr) alert('Dừng sớm do hết API key khả dụng:\n' + fatalErr);
      } else {
        log('Chế độ chuẩn hoá / dựng khung không cần ảnh: tổng hợp từ dữ liệu chính chủ & hồ sơ nền…', 'ok');
        setProg(65);
      }

      let orderedFresh = Object.keys(resultsByBatch)
        .map(Number).sort((a, b) => a - b)
        .map((k) => resultsByBatch[k]);

      // Tầng 1.5: Nếu số lô nhiều (> 8 lô), gom nhóm trung gian song song để giữ 100% chi tiết từ các chương đầu
      if (orderedFresh.length > 8 && !S.abort.signal.aborted) {
        const GROUP_SZ = 6;
        const groups = [];
        for (let i = 0; i < orderedFresh.length; i += GROUP_SZ) groups.push(orderedFresh.slice(i, i + GROUP_SZ));
        setStatus(`Đang hợp nhất trung gian ${orderedFresh.length} lô thành ${groups.length} cụm chi tiết cao…`);
        setProg(82);
        log(`Kích hoạt hợp nhất đa tầng (${groups.length} cụm song song) để không rơi rớt nhân vật phụ & thuật ngữ…`, 'ok');
        const condensed = new Array(groups.length);
        let gCur = 0;
        const gConc = Math.min(cfg.conc, groups.length);
        await Promise.all(Array.from({ length: gConc }, async () => {
          while (!S.abort.signal.aborted) {
            const gi = gCur++;
            if (gi >= groups.length) break;
            try {
              const gr = await VB.gemini.call(cfg.model, [{
                text: condenseGroupPrompt(gi + 1, groups.length, groups[gi].join('\n\n'), cfg.dst)
              }], {
                signal: S.abort.signal, maxTokens: 12288, temperature: 0.15, timeoutMs: 95000,
                onNote: (m) => log(`[Cụm ${gi + 1}] ${m}`, 'warn')
              });
              condensed[gi] = `===== CỤM TỔNG HỢP ${gi + 1}/${groups.length} =====\n${gr.text}`;
              log(`✓ Cụm ${gi + 1}/${groups.length} xong (${gr.text.length.toLocaleString('vi-VN')} ký tự)`, 'ok');
            } catch (e) {
              condensed[gi] = groups[gi].join('\n\n');
              log(`Cụm ${gi + 1} giữ nguyên dữ liệu thô (${e.message})`, 'warn');
            }
          }
        }));
        orderedFresh = condensed.filter(Boolean);
      }

      if ((orderedFresh.length || (!S.pages.length && (metaTruth || hasBaseOnly))) && !S.abort.signal.aborted) {
        setStatus('Đang biên soạn Hồ sơ Ngữ cảnh 8 phần chuyên sâu…');
        setProg(90);
        log(`Tổng hợp Hồ sơ Ngữ cảnh 8 phần độ chi tiết cao (${orderedFresh.length ? orderedFresh.length + ' khối dữ liệu' : 'chuẩn hoá hồ sơ'})…`);
        try {
          const r = await VB.gemini.call(cfg.model, [{
            text: mergePrompt({
              base, fresh: orderedFresh.join('\n\n'), genres, notes, series,
              dst: cfg.dst, rangeLabel: 'CHƯƠNG ' + range, metaTruth
            })
          }], {
            signal: S.abort.signal, maxTokens: 24576, temperature: 0.2, timeoutMs: 115000,
            onNote: (m) => log(m, 'warn')
          });

          let final = r.text.replace(/^```[a-z]*\n?|```$/gm, '').trim();
          if (base && final.length < base.length * 0.85) {
            log('Bản gộp ngắn hơn hồ sơ nền — kích hoạt bảo hiểm chống mất dữ liệu, giữ nguyên hồ sơ nền và nối phần mới.', 'warn');
            final = base + `\n\n===== [BỔ SUNG CHƯƠNG ${range}] =====\n` + final;
          }
          $('c-out').value = final;
          const sec = ((performance.now() - t0) / 1000).toFixed(1);
          $('c-outinfo').textContent = `${final.length.toLocaleString('vi-VN')} ký tự · ${series} (${range}) · hoàn tất trong ${sec}s`;
          renderOutputInspector();
          clearCkpt();

          const libName = `${series} ${range}`.trim();
          VB.ctx.libSave(libName, final, 'context');
          refreshLib(libName);
          setBase(final, libName, libName);

          if (cfg.autoApply) {
            syncToMainTranslator(final, series, range);
            log(`✔ Hoàn tất trong ${sec}s (${final.length.toLocaleString('vi-VN')} ký tự) — đã lưu thư viện & kích hoạt cho Trang chính + Dịch hàng loạt.`, 'ok');
            VB.toast(`✔ Đã tạo & kích hoạt hồ sơ ngữ cảnh (${final.length.toLocaleString('vi-VN')} ký tự)!`, 4500);
          } else {
            log(`✔ Hoàn tất trong ${sec}s (${final.length.toLocaleString('vi-VN')} ký tự) — đã lưu vào thư viện.`, 'ok');
            VB.toast('✔ Đã tạo xong hồ sơ ngữ cảnh 8 phần!', 4000);
          }
        } catch (e) {
          log('Lỗi bước tổng hợp: ' + e.message, 'bad');
          $('c-out').value = (base ? base + '\n\n' : '') + '===== DỮ LIỆU THÔ ĐÃ TRÍCH TỪ CÁC LÔ =====\n' + orderedFresh.join('\n\n');
          renderOutputInspector();
        }
      }
    } finally {
      S.running = false; setProg(100);
      $('c-start').disabled = false; $('c-stop').disabled = true;
      updateResumeBtn();
      setStatus(S.abort.signal.aborted ? 'Đã dừng (có thể bấm Tiếp tục từ lô dở).' : '✔ Hoàn tất — kiểm tra thẻ 8 phần ở mục 5.');
    }
  }

  /* ------------------------- Thư viện ngữ cảnh nền (đồng bộ tức thì) ------------------------- */
  const SRC_TAG = { file: '📄 File đã nạp', main: '🏠 Trang chính', batch: '📦 Batch', context: '✨ Context', lib: '📚 Đã lưu', ctxlib: '📚 Thư viện' };

  function refreshLib(preferName) {
    const sel = $('c-lib');
    if (!sel) return;
    const prevName = preferName !== undefined ? preferName : (sel.selectedOptions[0] && sel.selectedOptions[0].dataset.name) || S.baseName || '';
    const list = VB.ctx.libList();
    sel.innerHTML = '';
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = list.length
      ? `— Chọn hồ sơ / file ngữ cảnh nền (${list.length} bản sẵn có) —`
      : '— Chưa có hồ sơ đã lưu (bấm "📄 Chọn file nền" để nạp) —';
    sel.appendChild(ph);

    let matchedVal = '';
    list.forEach((it, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.dataset.name = it.name;
      const prefix = SRC_TAG[it.source] || '📚 Đã lưu';
      const dateStr = it.at ? new Date(it.at).toLocaleDateString('vi-VN') : '';
      o.textContent = `${prefix}: ${it.name} (${(it.text || '').length.toLocaleString('vi-VN')} ký tự${dateStr ? ' · ' + dateStr : ''})`;
      if (prevName && it.name === prevName) matchedVal = String(i);
      sel.appendChild(o);
    });
    sel.value = matchedVal;
    const delBtn = $('c-libdel');
    if (delBtn) delBtn.disabled = !list.length;
  }

  function setBase(text, name, selectInLib) {
    S.base = String(text || '').trim();
    S.baseName = S.base ? (name || 'Hồ sơ nền') : '';
    const info = $('c-baseinfo');
    const viewBtn = $('c-baseview');
    if (S.base) {
      info.innerHTML = `<b style="color:var(--ok,#5fb3a3)">✔ Đang chọn bản nền: ${esc(S.baseName)}</b> · <b>${S.base.length.toLocaleString('vi-VN')}</b> ký tự ` +
        `<span class="vbs-hint">(sẽ tự động giữ nguyên &amp; cộng dồn khi tạo hồ sơ mới, hoặc bấm <b>👁 Xem ở mục 5</b> để dùng/chỉnh sửa ngay)</span>`;
      if (viewBtn) viewBtn.hidden = false;
      if (selectInLib !== undefined) refreshLib(selectInLib);
    } else {
      info.innerHTML = 'Chưa chọn bản nền nào. Khi bấm <b>📄 Chọn file nền</b> hoặc chọn từ danh sách trên, hồ sơ sẽ hiển thị và kích hoạt tại đây.';
      if (viewBtn) viewBtn.hidden = true;
      if ($('c-lib')) $('c-lib').value = '';
    }
  }

  function previewBaseInInspector(scrollThere) {
    if (!S.base) return;
    $('c-out').value = S.base;
    $('c-outinfo').textContent = `Đang xem bản nền: ${S.baseName} · ${S.base.length.toLocaleString('vi-VN')} ký tự`;
    renderOutputInspector();
    if (scrollThere) {
      const sec5 = $('c-cards') || $('c-out');
      if (sec5 && sec5.scrollIntoView) sec5.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function autoMatchBaseFromLib() {
    if (!$('c-autobase').checked || S.base) return;
    const series = ($('c-series').value || '').trim().toLowerCase();
    const lib = VB.ctx.libList();
    if (!lib.length || !series) return;
    const hit = lib.find((it) => String(it.name || '').toLowerCase().includes(series));
    if (hit) {
      setBase(hit.text, hit.name, hit.name);
      log(`Tự động khớp hồ sơ nền từ thư viện: ${hit.name} (${hit.text.length.toLocaleString('vi-VN')} ký tự)`, 'ok');
    }
  }

  function loadSelectedFromDropdown(alsoPreview) {
    const idx = $('c-lib').value;
    if (idx === '') {
      if (alsoPreview) VB.toast('Hãy chọn một hồ sơ trong danh sách trước.');
      return;
    }
    const it = VB.ctx.libList()[parseInt(idx, 10)];
    if (!it) return;
    setBase(it.text, it.name, it.name);
    if (!$('c-out').value.trim() || alsoPreview) previewBaseInInspector(false);
    log(`Đã chọn hồ sơ nền: ${it.name} (${(it.text || '').length.toLocaleString('vi-VN')} ký tự)`, 'ok');
    VB.toast(`Đã nạp bản nền: ${it.name}`);
  }

  /* ------------------------- Sự kiện ------------------------- */
  function bind() {
    $('c-folder').onchange = (e) => { addLooseOrFolderFiles(e.target.files); e.target.value = ''; };
    $('c-zip').onchange = async (e) => {
      for (const f of Array.from(e.target.files || [])) {
        try { await addZip(f); } catch (x) { setStatus('Lỗi đọc zip/cbz: ' + x.message); }
      }
      e.target.value = '';
    };
    $('c-imgs').onchange = (e) => { addLooseOrFolderFiles(e.target.files); e.target.value = ''; };
    $('c-clear-src').onclick = () => { S.chapters = []; S.pages = []; clearCkpt(); renderSrc(); };

    const d = $('c-drop');
    ['dragenter', 'dragover'].forEach((t) => d.addEventListener(t, (e) => { e.preventDefault(); d.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => d.addEventListener(t, (e) => { e.preventDefault(); d.classList.remove('over'); }));
    d.addEventListener('drop', async (e) => {
      const dirFiles = await readDroppedEntries(e.dataTransfer).catch(() => null);
      const fs = dirFiles || Array.from(e.dataTransfer.files || []);
      for (const f of fs) {
        if (/\.(zip|cbz)$/i.test(f.name)) {
          try { await addZip(f); } catch (x) { setStatus('Lỗi zip/cbz: ' + x.message); }
        }
      }
      addLooseOrFolderFiles(fs.filter((f) => !/\.(zip|cbz)$/i.test(f.name)));
    });

    $('c-lookup').onclick = () => lookupOfficial();
    $('c-series').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupOfficial(); } });
    $('c-series').addEventListener('change', autoMatchBaseFromLib);

    $('c-start').onclick = () => run(false);
    $('c-resume').onclick = () => run(true);
    $('c-stop').onclick = () => { if (S.abort) S.abort.abort(); setStatus('Đang dừng…'); };

    $('c-basefile').onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const loaded = [];
      for (const f of files) {
        try {
          const text = String(await VB.file.read(f) || '').trim();
          if (!text) { VB.toast(`File ${f.name} rỗng.`); continue; }
          VB.ctx.libSave(f.name, text, 'file');
          loaded.push({ name: f.name, text });
        } catch (x) { alert('Không đọc được file ' + f.name + ': ' + x.message); }
      }
      e.target.value = '';
      if (!loaded.length) return;

      const combinedText = loaded.length === 1
        ? loaded[0].text
        : loaded.map((x) => `===== FILE: ${x.name} =====\n${x.text}`).join('\n\n');
      const label = loaded.length === 1
        ? loaded[0].name
        : `${loaded[0].name} (+${loaded.length - 1} file)`;
      if (loaded.length > 1) VB.ctx.libSave(label, combinedText, 'file');

      setBase(combinedText, label, label);
      if (!$('c-series').value.trim()) {
        $('c-series').value = loaded[0].name.replace(/\.(txt|md|json|csv|docx)$/i, '').replace(/[_-]+/g, ' ').trim();
      }
      if (!$('c-out').value.trim()) previewBaseInInspector(false);
      log(`✔ Đã nạp & thêm vào danh sách chọn: ${label} (${combinedText.length.toLocaleString('vi-VN')} ký tự)`, 'ok');
      VB.toast(`✔ Đã nạp file ngữ cảnh: ${label}`);
    };

    // Đổi lựa chọn trên dropdown → nạp làm bản nền ngay lập tức, không cần bấm thêm nút
    $('c-lib').onchange = () => {
      if ($('c-lib').value === '') return;
      loadSelectedFromDropdown(false);
    };
    $('c-libload').onclick = () => loadSelectedFromDropdown(true);
    if ($('c-baseview')) $('c-baseview').onclick = () => { previewBaseInInspector(true); VB.toast('Đã mở bản nền ở mục 5'); };
    if ($('c-libdel')) {
      $('c-libdel').onclick = () => {
        const idx = $('c-lib').value;
        if (idx === '') { VB.toast('Hãy chọn một hồ sơ trong danh sách để xoá.'); return; }
        const it = VB.ctx.libList()[parseInt(idx, 10)];
        if (!it) return;
        if (!confirm(`Xoá "${it.name}" khỏi thư viện hồ sơ đã lưu?`)) return;
        VB.ctx.libRemove(it.name);
        if (S.baseName === it.name) setBase('', '');
        refreshLib('');
        VB.toast('Đã xoá khỏi thư viện: ' + it.name);
      };
    }
    $('c-baseclear').onclick = () => { setBase('', ''); VB.toast('Đã bỏ chọn bản nền'); };

    $('c-apply').onclick = () => {
      const t = $('c-out').value.trim() || S.base;
      if (!t) { alert('Chưa có nội dung hồ sơ.'); return; }
      if (!$('c-out').value.trim() && S.base) previewBaseInInspector(false);
      syncToMainTranslator(t, $('c-series').value.trim() || S.baseName, $('c-range').value.trim() || guessRange());
      VB.toast('✔ Đã kích hoạt làm ngữ cảnh hiện hành cho cả Trang chính & Dịch hàng loạt!', 3500);
    };
    $('c-save').onclick = () => {
      const t = $('c-out').value.trim(); if (!t) { alert('Chưa có nội dung.'); return; }
      const name = `${$('c-series').value.trim() || S.baseName || 'Tác phẩm'} ${$('c-range').value.trim() || guessRange() || ''}`.trim();
      VB.ctx.libSave(name, t, 'context');
      refreshLib(name);
      setBase(t, name, name);
      VB.toast('Đã lưu vào thư viện: ' + name);
    };
    $('c-copy').onclick = () => VB.file.copy($('c-out').value || S.base);
    $('c-txt').onclick = () => VB.file.saveAs($('c-out').value || S.base, 'txt', `${$('c-series').value || S.baseName || 'ngu-canh'} ${$('c-range').value || ''}`);
    $('c-docx').onclick = () => VB.file.saveAs($('c-out').value || S.base, 'docx', `${$('c-series').value || S.baseName || 'ngu-canh'} ${$('c-range').value || ''}`);

    window.addEventListener('vbs:ctx', () => refreshLib());
    window.addEventListener('storage', (e) => {
      if (/context|visionbox_ext|vbs_batch_adv/.test(e.key || '')) refreshLib();
    });
    window.addEventListener('beforeunload', (e) => { if (S.running) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ------------------------- Khởi động & nhận seed ------------------------- */
  renderGenres(); bind(); refreshLib(); renderSrc(); renderOutputInspector();

  try {
    const rawSeed = sessionStorage.getItem('vx_studio_seed');
    if (rawSeed) {
      sessionStorage.removeItem('vx_studio_seed');
      const seed = JSON.parse(rawSeed);
      if (seed && seed.id) {
        if (seed.characters && seed.characters.length) applyMeta(seed);
        else {
          const t = seed.title && (seed.title.english || seed.title.romaji || seed.title.native);
          if (t) $('c-series').value = t;
          lookupOfficial(seed.id);
        }
      }
    }
  } catch (_) {}

  if ($('c-autobase').checked && !S.base) {
    const cur = VB.ctx.get();
    if (cur && !$('c-series').value) {
      $('c-out').value = cur;
      renderOutputInspector();
    }
  }
})();
