/* =============================================================================
 * vb-batch.js — trang Dịch hàng loạt (batch.html) v3
 * Cần: jszip.min.js, vb-models.js, vb-shared.js, vb-batch-adv.js nạp trước.
 *  - Nạp THƯ MỤC / .zip / ảnh rời (kéo-thả được cả thư mục nhiều cấp)
 *  - Xuất đúng định dạng chuẩn của trang chính: bản dịch + dòng gốc (*)
 *  - Trang trắng bỏ qua ngay tại máy; model báo trang không chữ → không tốn dịch
 *  - Hàng đợi chung nhiều luồng, cache trang trùng, chạy lại chỉ dịch trang lỗi
 * ========================================================================== */
(function () {
  'use strict';
  const VB = window.VBS;
  if (!VB || !document.getElementById('b-list')) return;
  const $ = VB.$, sleep = VB.sleep;
  const CFG = 'vbs_batch_cfg_v2';
  const IMG_RE = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
  const NAMES = { ja: 'Japanese', ko: 'Korean', zh: 'Chinese', en: 'English', vi: 'Vietnamese' };
  const EMPTY = '(không có chữ)';
  const S = { chapters: [], running: false, abort: null, done: 0, total: 0, fails: 0, used: '', cache: new Map() };
  const adv = () => (VB.adv ? VB.adv.cfg : { marker: '*', sfxTag: '(sfx)', enabled: false });

  const setStatus = t => { const e = $('b-status'); if (e) e.textContent = t; };
  const setProg = p => { const e = $('b-progress'); if (e) e.style.width = Math.max(0, Math.min(100, p)) + '%'; };
  function log(m, c) {
    const b = $('b-log'); if (!b) return;
    const d = document.createElement('div'); if (c) d.className = c;
    d.textContent = `[${new Date().toLocaleTimeString('vi-VN')}] ${m}`;
    b.appendChild(d); b.scrollTop = b.scrollHeight;
  }
  function refreshCtx() {
    const e = $('b-ctxinfo'); if (!e) return;
    if (!VB.adv) { e.textContent = ''; return; }
    const n = VB.adv.build().length;
    e.textContent = !adv().enabled ? '· ngữ cảnh: đang TẮT' : n ? `· ngữ cảnh: ${n.toLocaleString('vi-VN')} ký tự` : '· chưa có ngữ cảnh — bấm ⚙ Nâng cao';
  }
  function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

  /* ---------------------------------------- chuẩn hoá 1 dòng cho raw & dịch */
  const CJK_JOIN_RE = /([\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60])[ \t]*[\r\n]+[ \t]*([\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60])/g;

  function oneLineRaw(str, srcLang) {
    let s = String(str || '').replace(/\r\n?/g, '\n').trim();
    if (!s) return '';
    // Nối liền các cột dọc CJK trong cùng 1 bóng thoại/khung dẫn thành 1 hàng duy nhất
    if (!srcLang || srcLang === 'ja' || srcLang === 'zh') {
      let prev;
      do { prev = s; s = s.replace(CJK_JOIN_RE, '$1$2'); } while (s !== prev);
    }
    return s.replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  }

  function oneLineTr(str) {
    return String(str || '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  }

  /* -------------------------------------------------------------- prompt tối ưu */
  const SCHEMA = {
    type: 'OBJECT',
    properties: {
      no_text: { type: 'BOOLEAN' },
      lines: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: { src: { type: 'STRING' }, tr: { type: 'STRING' }, sfx: { type: 'BOOLEAN' } },
          required: ['src', 'tr']
        }
      }
    },
    required: ['lines']
  };
  function styleBlock(dst) {
    const s = window.STYLE_SKILL;
    return s && typeof s.buildBlock === 'function' ? s.buildBlock(NAMES[dst] || 'Vietnamese', 'translate') : '';
  }

  function prompt(o) {
    const src = NAMES[o.src] || o.src, dst = NAMES[o.dst] || o.dst;
    const isCjkNoSpace = o.src === 'ja' || o.src === 'zh';
    const order = o.type === 'webtoon'
      ? 'WEBTOON order: strictly top-to-bottom; on the same horizontal row, left-to-right.'
      : 'MANGA order: panel tiers top-to-bottom; within each tier, panels RIGHT-to-LEFT; within a panel, rightmost/highest bubble first.';
    const joinHint = isCjkNoSpace
      ? 'In vertical tategaki or multi-column boxes, read columns RIGHT-to-LEFT inside that bubble/box and concatenate wrapped columns seamlessly into ONE continuous single-line string (only put a space between distinct labels like chapter number + title, e.g. "第39話 言語の七番目の機能"). Ignore furigana/ruby.'
      : 'Join wrapped rows inside the same bubble with a single space into ONE single-line string.';

    const p = [];
    // Tiền tố tĩnh đặt đầu để Gemini tận dụng implicit prefix caching giữa các trang
    if (o.context) {
      p.push(
        '=== PROJECT BIBLE / STORY CONTEXT (AUTHORITATIVE — NEVER OUTPUT THIS BLOCK) ===',
        o.context,
        '=== HOW TO APPLY CONTEXT ===',
        '- Character names/spellings (PHẦN 3), bidirectional pronoun pairs A → B (PHẦN 4), glossary terms (PHẦN 5), and raw-script lookups/character voices (PHẦN 7–8) OVERRIDE guesswork.',
        '- Use context ONLY to disambiguate speaker, gender, pronouns, and terminology; never invent dialogue absent from the image.',
        '=== END CONTEXT ===',
        ''
      );
    }

    p.push(
      `You are an elite comic OCR + localization engine (${src} → ${dst}). Inspect the attached page image directly.`,
      '',
      '1. READING ORDER & BUBBLE GROUPING',
      `- ${order}`,
      '- ONE array item = ONE speech bubble, ONE thought cloud, ONE rectangular caption box, OR ONE coherent borderless narration cluster.',
      '- Two separate bubble outlines = two separate items, even if touching or continuing a sentence.',
      '- SINGLE-LINE MANDATE (CRITICAL): Neither "src" nor "tr" may EVER contain a newline (\\n). Merge all wrapped rows/columns belonging to the same bubble or narration block onto ONE single line.',
      `- ${joinHint}`,
      '',
      '2. VISUAL GROUNDING & PRONOUNS',
      '- Trace bubble tails, eye-lines, posture, age, gender, uniform/rank, and facial micro-expressions + raw pronouns/honorifics (俺/僕/私/お前/貴様/-さん/-先輩, 나/저/형/오빠/선배, 我/本座/师兄…) to lock the exact speaker→listener relationship.',
      o.dst === 'vi'
        ? '- Choose natural, consistent 2-way Vietnamese pronoun pairs (tôi–cậu, tớ–cậu, anh–em, chị–em, tao–mày, ta–ngươi, con–bố/mẹ, tiền bối–em…) matching the relationship and STORY CONTEXT. Keep pairs stable across the page unless emotions burst.'
        : `- Keep register, politeness, and forms of address natural and consistent in ${dst}.`,
      '- Match register to container: speech bubbles = natural spoken dialogue; cloud/dotted bubbles = inner monologue; rectangular/floating captions = tight narrative prose.',
      '',
      '3. TRANSLATION QUALITY & FILTERING',
      `- Translate contextual meaning and subtext into vivid, idiomatic ${dst} (never stiff word-for-word translationese). Preserve each character's voice, stammering, cut-off lines, elongated sounds ("〜" → lengthened sound, NOT "..."), and sentence-final emotion. Use normal sentence case.`,
      '- Skip watermarks, page numbers, scanlation credits, and illegible scribbles.',
      o.skipSfx
        ? '- IGNORE all sound effects / onomatopoeia drawn directly on the artwork without a bubble/box.'
        : '- Include standalone sound effects drawn on the artwork in true reading position with "sfx": true and a crisp, punchy SFX rendering.',
      '- If the entire page has NO readable text, return {"no_text": true, "lines": []}.'
    );
    if (o.style) { const sg = styleBlock(o.dst); if (sg) p.push('', sg.slice(0, 3600)); }
    if (o.sliced) p.push('', `NOTE: The image is split into ${o.sliceCount} slightly overlapping vertical slices of ONE continuous page. Read across slices seamlessly and do NOT duplicate text at slice boundaries.`);
    p.push('', 'OUTPUT: Valid JSON only (no markdown, no "\\n" inside "src" or "tr"): {"no_text": false, "lines": [{"src": "...", "tr": "...", "sfx": false}]}');
    return p.join('\n');
  }

  function parseResult(raw, skipSfx, srcLang) {
    const t = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    let j = null;
    try { j = JSON.parse(t); } catch (_) {
      const a = t.indexOf('{'), b = t.lastIndexOf('}');
      if (a >= 0 && b > a) { try { j = JSON.parse(t.slice(a, b + 1)); } catch (_) {} }
    }
    if (j && typeof j === 'object') {
      if (j.no_text && (!Array.isArray(j.lines) || !j.lines.length)) return { lines: [], empty: true };
      let lines = (Array.isArray(j.lines) ? j.lines : []).map(l => ({
        src: oneLineRaw((l && l.src) || '', srcLang),
        tr: oneLineTr((l && l.tr) || ''),
        sfx: !!(l && l.sfx)
      })).filter(l => l.src || l.tr);
      if (skipSfx) lines = lines.filter(l => !l.sfx);
      return { lines, empty: !lines.length };
    }
    const lines = t.split('\n').map(s => oneLineTr(s)).filter(s => s && !/^\[?\s*no[ _-]?text\s*\]?$/i.test(s)).map(s => ({ src: '', tr: s, sfx: false }));
    return { lines, empty: !lines.length };
  }

  /* ----------------------------------------------------------- dịch 1 trang (giải mã ảnh 1 lượt) */
  async function runPage(p, cfg, ctx, sig, signal) {
    const imgs = await VB.img.parts(p.blob, cfg.width, cfg.slice, true);
    if (imgs.blank) return { lines: [], empty: true, local: true };
    const ck = (imgs.hash || (p.name + ':' + p.blob.size)) + '|' + sig;
    if (S.cache.has(ck)) return Object.assign({ cached: true }, S.cache.get(ck));
    const parts = [{ text: prompt(Object.assign({}, cfg, { context: ctx, sliced: imgs.length > 1, sliceCount: imgs.length })) }];
    imgs.forEach(b => parts.push({ inline_data: { mime_type: imgs.mime || 'image/webp', data: b } }));
    const r = await VB.gemini.call(cfg.model, parts, {
      signal, json: true, schema: SCHEMA, fast: cfg.fast,
      maxTokens: cfg.fast ? 8192 : 16384, temperature: 0.25, timeoutMs: 65000,
      onNote: m => log(`${p.name}: ${m}`, 'warn')
    });
    if (r.model !== S.used) { S.used = r.model; const e = $('b-modelinfo'); if (e) e.textContent = '· đang gọi: ' + r.model; }
    const res = parseResult(r.text, cfg.skipSfx, cfg.src);
    S.cache.set(ck, res);
    return res;
  }

  /* --------------------------------------------- định dạng chuẩn (raw luôn nằm gọn trên 1 hàng) */
  const pad2 = n => String(n).padStart(2, '0');
  function format(ch) {
    const a = adv(), bi = $('b-bi').checked, mk = a.marker || '*', tag = a.sfxTag || '(sfx)';
    const srcLang = ($('b-src') && $('b-src').value) || 'ja';
    const out = [`=== ${ch.name} ===`, ''];
    ch.pages.forEach((p, i) => {
      out.push(`[Trang ${pad2(i + 1)} — ${p.name}]`);
      const r = p.res;
      if (!r) out.push('(chưa dịch)');
      else if (r.error) out.push('⚠ LỖI: ' + r.error);
      else if (r.empty || !r.lines.length) out.push(EMPTY);
      else r.lines.forEach(l => {
        const pre = l.sfx ? tag + ' ' : '';
        const cleanTr = oneLineTr(l.tr) || '⟨thiếu bản dịch⟩';
        const cleanSrc = oneLineRaw(l.src, srcLang);
        out.push(pre + cleanTr);
        if (bi && cleanSrc) out.push(mk + pre + cleanSrc);
        if (bi) out.push('');
      });
      out.push('');
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }
  function reformat() { S.chapters.forEach(c => { if (c.result && !c.edited) c.result = format(c); }); renderResults(); }

  /* ----------------------------------------------------------------- UI */
  function counts() {
    if (S.running) return;
    const sel = S.chapters.filter(c => c.sel), pg = sel.reduce((s, c) => s + c.pages.length, 0);
    setStatus(sel.length ? `Đã chọn ${sel.length} chương · ${pg} trang.` : 'Chưa chọn chương nào.');
  }
  function renderList() {
    const box = $('b-list'), kw = ($('b-filter').value || '').trim().toLowerCase();
    box.innerHTML = '';
    if (!S.chapters.length) { box.innerHTML = '<p class="vbs-hint">Chưa nạp chương nào.</p>'; counts(); return; }
    S.chapters.forEach(c => {
      if (kw && !c.name.toLowerCase().includes(kw)) return;
      const row = document.createElement('label');
      row.className = 'vbs-chapter' + (c.status === 'run' ? ' run' : c.status === 'done' ? ' done' : c.status === 'err' ? ' err' : '');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = c.sel;
      cb.onchange = () => { c.sel = cb.checked; counts(); };
      const nm = document.createElement('span'); nm.className = 'vbs-chapter-name'; nm.textContent = c.name;
      const me = document.createElement('span'); me.className = 'vbs-hint';
      const ok = c.pages.filter(p => p.res && !p.res.error).length;
      me.textContent = `${c.pages.length} trang` + (ok ? ` · xong ${ok}` : '') +
        (c.status === 'done' ? ' · ✔ Hoàn thành' : c.status === 'err' ? ' · ✘ ' + c.err : c.status === 'run' ? ' · đang dịch…' : '');
      row.append(cb, nm, me); box.appendChild(row);
    });
    counts();
  }
  function renderResults() {
    const box = $('b-results'); box.innerHTML = '';
    const done = S.chapters.filter(c => c.result);
    if (!done.length) { box.innerHTML = '<p class="vbs-hint">Chưa có kết quả.</p>'; return; }
    done.forEach(c => {
      const card = document.createElement('div'); card.className = 'vbs-result';
      const ta = document.createElement('textarea'); ta.rows = 12; ta.value = c.result;
      ta.oninput = () => { c.result = ta.value; c.edited = true; };
      const head = document.createElement('div'); head.className = 'vbs-row';
      const mk = (t, f) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'vbs-btn'; b.textContent = t; b.onclick = f; return b; };
      const h = document.createElement('b'); h.textContent = c.name;
      const sp = document.createElement('span'); sp.className = 'vbs-sp';
      head.append(h, sp, mk('Copy', () => VB.file.copy(ta.value)),
        mk('⬇ .txt', () => VB.file.saveAs(ta.value, 'txt', c.name)),
        mk('⬇ .docx', () => VB.file.saveAs(ta.value, 'docx', c.name)));
      card.append(head, ta); box.appendChild(card);
    });
  }

  /* ------------------------------------------------------- nạp nguồn ảnh */
  function addChapters(list, label) {
    let pages = 0;
    list.forEach(c => {
      if (!c.pages.length) return;
      c.pages.sort((a, b) => VB.coll.compare(a.name, b.name));
      let name = label && list.length > 1 ? `${label} / ${c.name}` : (label && c.name === '(gốc)' ? label : c.name);
      while (S.chapters.some(x => x.name === name)) name += ' *';
      S.chapters.push({ name, pages: c.pages.map(p => ({ name: p.name, blob: p.blob, res: null })), sel: true, status: 'idle', result: '', err: '' });
      pages += c.pages.length;
    });
    S.chapters.sort((a, b) => VB.coll.compare(a.name, b.name));
    renderList();
    const total = S.chapters.reduce((s, c) => s + c.pages.length, 0);
    $('b-zipinfo').textContent = `Đã nạp ${S.chapters.length} chương · ${total} trang.`;
    return pages;
  }
  async function addZip(file) {
    setStatus(`Đang đọc ${file.name}…`);
    const chs = await VB.zipToChapters(file);
    if (!chs.length) { setStatus(`${file.name}: không có ảnh.`); return; }
    addChapters(chs, file.name.replace(/\.zip$/i, ''));
  }
  /** files: [{file, path}] — path dạng "Truyện/Chap 1/001.png" */
  function addFileList(items) {
    const map = new Map();
    items.forEach(({ file, path }) => {
      if (!IMG_RE.test(file.name) || file.name.startsWith('.')) return;
      const segs = String(path || file.name).split('/').filter(Boolean);
      const dirs = segs.slice(0, -1);
      const ch = dirs.length > 1 ? dirs.slice(1).join(' / ') : (dirs[0] || 'Ảnh rời');
      const root = dirs.length > 1 ? dirs[0] : '';
      const key = root ? root + ' / ' + ch : ch;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ name: file.name, blob: file });
    });
    const list = Array.from(map, ([name, pages]) => ({ name, pages }));
    if (!list.length) { setStatus('Không tìm thấy ảnh nào (chỉ nhận jpg, png, webp, bmp, gif, avif).'); return; }
    const n = addChapters(list, '');
    log(`Nạp ${n} ảnh từ ${list.length} thư mục (đã lọc bỏ file không phải ảnh).`, 'ok');
  }
  function readEntry(entry, prefix, out) {
    return new Promise(res => {
      if (entry.isFile) entry.file(f => { out.push({ file: f, path: prefix + f.name }); res(); }, () => res());
      else if (entry.isDirectory) {
        const rd = entry.createReader(), all = [];
        const next = () => rd.readEntries(async ents => {
          if (!ents.length) { for (const e of all) await readEntry(e, prefix + entry.name + '/', out); res(); }
          else { all.push(...ents); next(); }
        }, () => res());
        next();
      } else res();
    });
  }

  /* --------------------------------------------------------------- cfg */
  const IDS = ['type', 'src', 'dst', 'conc', 'delay', 'width'];
  const readCfg = () => {
    const keys = Math.max(1, VB.keys.stat().usable);
    const cv = $('b-conc').value;
    return {
      model: $('b-model').value, type: $('b-type').value, src: $('b-src').value, dst: $('b-dst').value,
      conc: cv === 'auto' ? Math.min(6, Math.max(2, keys)) : Math.max(1, parseInt(cv, 10) || 1),
      delay: Math.max(0, parseInt($('b-delay').value, 10) || 0),
      width: Math.max(600, parseInt($('b-width').value, 10) || 1400),
      skipSfx: $('b-skipsfx').checked, style: $('b-style').checked, slice: $('b-slice').checked,
      fast: $('b-fast').checked
    };
  };
  const saveCfg = () => {
    try {
      const c = readCfg(); c.conc = $('b-conc').value; c.bilingual = $('b-bi').checked;
      localStorage.setItem(CFG, JSON.stringify(c));
    } catch (_) {}
  };
  function loadCfg() {
    try {
      const c = JSON.parse(localStorage.getItem(CFG) || '{}');
      const set = (id, v) => { const e = $(id); if (e && v != null) { if (e.type === 'checkbox') e.checked = !!v; else e.value = v; } };
      IDS.forEach(k => set('b-' + k, c[k]));
      set('b-skipsfx', c.skipSfx); set('b-style', c.style); set('b-slice', c.slice); set('b-bi', c.bilingual); set('b-fast', c.fast);
    } catch (_) {}
  }

  /* ------------------------------------------------------- chạy hàng đợi chống treo */
  async function start() {
    if (S.running) return;
    const sel = S.chapters.filter(c => c.sel);
    if (!sel.length) { alert('Chưa chọn chương nào.'); return; }
    if (!VB.keys.load().length) { alert('Chưa có API key. Bấm 🔑 trên thanh điều hướng.'); return; }
    VB.keys.reset();
    const cfg = readCfg(); saveCfg();
    const ctx = VB.adv ? VB.adv.build() : '';
    const sig = fnv([cfg.model, cfg.src, cfg.dst, cfg.type, cfg.skipSfx, cfg.style, ctx.length].join('|'));

    // Chỉ dịch trang chưa có kết quả hoặc bị lỗi → bấm lại ▶ = chạy tiếp/dịch lại trang lỗi
    const jobs = [];
    sel.forEach(ch => ch.pages.forEach(p => { if (!p.res || p.res.error) jobs.push({ ch, p }); }));
    if (!jobs.length) {
      if (!confirm('Mọi trang đã dịch xong. Dịch lại toàn bộ?')) return;
      sel.forEach(ch => ch.pages.forEach(p => { p.res = null; jobs.push({ ch, p }); }));
      S.cache.clear();
    }

    S.running = true; S.abort = new AbortController(); S.done = 0; S.fails = 0; S.used = '';
    S.total = jobs.length;
    $('b-start').disabled = true; $('b-stop').disabled = false; setProg(0);
    setStatus(`Đang khởi chạy ${cfg.conc} luồng cho ${jobs.length} trang…`);
    sel.forEach(c => { c.status = 'run'; c.err = ''; });
    renderList();
    log(`Bắt đầu ${sel.length} chương · ${jobs.length} trang · ${Math.min(cfg.conc, jobs.length)} luồng · model ${cfg.model}`);

    const t0 = Date.now(); let cur = 0, fatal = null, skipped = 0, dup = 0;
    const left = new Map(sel.map(c => [c, c.pages.filter(p => !p.res || p.res.error).length]));
    const finalized = new Set();
    const finishCh = (ch, quiet) => {
      if (finalized.has(ch)) return;
      finalized.add(ch);
      const errCount = ch.pages.filter(p => p.res && p.res.error).length;
      ch.status = errCount ? 'err' : 'done';
      ch.err = errCount ? `${errCount} trang lỗi` : '';
      ch.edited = false;
      ch.result = format(ch);
      if (!quiet) log(`✔ Hoàn tất chương: ${ch.name} (${ch.pages.length - errCount}/${ch.pages.length} trang)`, errCount ? 'warn' : 'ok');
      renderList(); renderResults();
    };

    VB.batch = { state: S };
    try {
      sel.forEach(ch => { if (left.get(ch) <= 0) finishCh(ch, true); });

      async function worker(w) {
        if (w) await sleep(w * 90, S.abort.signal);
        while (!fatal && !S.abort.signal.aborted) {
          const idx = cur++;
          const j = jobs[idx];
          if (!j) return;
          let aborted = false;
          try {
            j.p.res = await runPage(j.p, cfg, ctx, sig, S.abort.signal);
            if (j.p.res.local) skipped++;
            if (j.p.res.cached) dup++;
            S.fails = 0;
          } catch (e) {
            const m = String((e && e.message) || e);
            if (S.abort.signal.aborted || /Đã dừng/i.test(m)) { aborted = true; return; }
            j.p.res = { error: m };
            log(`✘ ${j.ch.name} · ${j.p.name}: ${m}`, 'bad');
            if (/Không còn API key|Key không hợp lệ/.test(m) || ++S.fails >= Math.max(6, cfg.conc + 3)) {
              fatal = new Error(m);
            }
          } finally {
            if (!aborted) {
              S.done++;
              const rem = (left.get(j.ch) || 1) - 1;
              left.set(j.ch, rem);
              const sec = Math.max(0.5, (Date.now() - t0) / 1000);
              const eta = S.done ? Math.max(0, Math.round((sec / S.done) * (S.total - S.done))) : 0;
              setProg(S.total ? (S.done / S.total) * 100 : 100);
              setStatus(`Đang dịch ${S.done}/${S.total} trang · ${(S.done / sec * 60).toFixed(1)} trang/phút · còn ~${eta}s`);
              if (rem <= 0) finishCh(j.ch, false);
            }
          }
          if (!fatal && !S.abort.signal.aborted && cur < jobs.length && cfg.delay && j.p.res && !j.p.res.local && !j.p.res.cached) {
            await sleep(cfg.delay, S.abort.signal);
          }
        }
      }

      await Promise.all(Array.from({ length: Math.min(cfg.conc, jobs.length) }, (_, i) => worker(i)));
    } finally {
      // Đảm bảo MỌI chương đã đủ kết quả đều được đóng sổ hoàn thành, không bao giờ kẹt trạng thái 'run'
      sel.forEach(ch => {
        const allDone = ch.pages.every(p => p.res);
        if (allDone) {
          finishCh(ch, false);
        } else if (ch.status === 'run') {
          const hasAny = ch.pages.some(p => p.res);
          ch.status = hasAny ? 'err' : 'idle';
          ch.err = S.abort.signal.aborted ? 'đã dừng' : 'chưa xong';
          if (hasAny && !ch.edited) ch.result = format(ch);
        }
      });
      S.running = false;
      $('b-start').disabled = false;
      $('b-stop').disabled = true;
      renderList(); renderResults();
    }

    const elapsed = Math.max(1, Math.round((Date.now() - t0) / 1000));
    if (skipped || dup) log(`Tối ưu: bỏ qua ${skipped} trang trắng tại máy, tái sử dụng ${dup} trang trùng.`, 'ok');

    if (fatal) {
      setStatus('⚠ Đã dừng sớm vì lỗi lặp lại: ' + fatal.message);
      log('DỪNG SỚM — ' + fatal.message, 'bad');
      VB.toast('⚠ Dừng sớm do lỗi API — bấm ▶ để dịch tiếp trang lỗi', 5000);
      alert('Đã dừng vì lỗi lặp lại:\n\n' + fatal.message + '\n\nBấm ▶ lần nữa để chạy tiếp các trang lỗi/chưa dịch.');
    } else if (S.abort.signal.aborted) {
      const finishedAll = sel.every(ch => ch.pages.every(p => p.res && !p.res.error));
      if (finishedAll) {
        setProg(100);
        setStatus(`✔ ĐÃ HOÀN THÀNH ${sel.length} chương (${S.total} trang) trong ${elapsed}s.`);
        log(`✔ HOÀN TẤT TOÀN BỘ ${sel.length} chương (${S.total} trang) trong ${elapsed}s!`, 'ok');
        VB.toast(`✔ Đã dịch xong toàn bộ ${sel.length} chương!`, 4500);
      } else {
        setStatus(`Đã dừng ở ${S.done}/${S.total} trang — bấm ▶ để chạy tiếp phần còn lại.`);
        log(`Đã dừng theo yêu cầu (${S.done}/${S.total} trang).`, 'warn');
      }
    } else {
      setProg(100);
      const errPages = sel.reduce((s, ch) => s + ch.pages.filter(p => !p.res || p.res.error).length, 0);
      const okSummary = errPages
        ? `✔ Đã xử lý xong ${S.total} trang trong ${elapsed}s (còn ${errPages} trang lỗi — bấm ▶ để thử lại riêng trang lỗi).`
        : `✔ ĐÃ HOÀN THÀNH ${sel.length} chương · ${S.total} trang trong ${elapsed}s!`;
      setStatus(okSummary);
      log(okSummary, errPages ? 'warn' : 'ok');
      VB.toast(errPages ? `Xong (${errPages} trang lỗi cần chạy lại)` : `✔ Đã dịch hoàn tất ${sel.length} chương (${S.total} trang)!`, 5000);
    }
  }

  async function zipAll() {
    const done = S.chapters.filter(c => c.result);
    if (!done.length) { alert('Chưa có kết quả.'); return; }
    const z = new JSZip(), used = new Set();
    done.forEach(c => { let n = VB.file.safeName(c.name), i = 2; while (used.has(n)) n = VB.file.safeName(c.name) + ' (' + i++ + ')'; used.add(n); z.file(n + '.txt', c.result); });
    z.file('_TAT-CA.txt', done.map(c => c.result).join('\n'));
    setStatus('Đang nén…');
    VB.file.download(await z.generateAsync({ type: 'blob' }), 'visionbox-ban-dich.zip');
    setStatus(`Đã tải ${done.length} chương.`);
  }

  /* ------------------------------------------------------------- sự kiện */
  function bind() {
    $('b-zip').onchange = async e => { for (const f of Array.from(e.target.files || [])) { try { await addZip(f); } catch (x) { setStatus('Lỗi zip: ' + x.message); } } e.target.value = ''; };
    $('b-folder').onchange = e => { addFileList(Array.from(e.target.files || []).map(f => ({ file: f, path: f.webkitRelativePath || f.name }))); e.target.value = ''; };
    $('b-imgs').onchange = e => { addFileList(Array.from(e.target.files || []).map(f => ({ file: f, path: f.name }))); e.target.value = ''; };
    const d = $('b-drop');
    ['dragenter', 'dragover'].forEach(t => d.addEventListener(t, e => { e.preventDefault(); d.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(t => d.addEventListener(t, e => { e.preventDefault(); d.classList.remove('over'); }));
    d.addEventListener('drop', async e => {
      const items = Array.from(e.dataTransfer.items || []).map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
      const loose = [];
      if (items.length) { for (const en of items) await readEntry(en, '', loose); }
      else Array.from(e.dataTransfer.files || []).forEach(f => loose.push({ file: f, path: f.name }));
      for (const it of loose.filter(x => /\.(zip|cbz)$/i.test(x.file.name))) { try { await addZip(it.file); } catch (x) { setStatus('Lỗi zip/cbz: ' + x.message); } }
      const imgs = loose.filter(x => IMG_RE.test(x.file.name));
      if (imgs.length) addFileList(imgs);
    });

    $('b-all').onclick = () => { S.chapters.forEach(c => c.sel = true); renderList(); };
    $('b-none').onclick = () => { S.chapters.forEach(c => c.sel = false); renderList(); };
    $('b-invert').onclick = () => { S.chapters.forEach(c => c.sel = !c.sel); renderList(); };
    $('b-clear').onclick = () => { if (S.running) return; if (confirm('Xoá toàn bộ chương đã nạp?')) { S.chapters = []; S.cache.clear(); renderList(); renderResults(); $('b-zipinfo').textContent = ''; } };
    $('b-filter').oninput = renderList;
    $('b-start').onclick = start;
    $('b-stop').onclick = () => { if (S.abort) S.abort.abort(); setStatus('Đang dừng…'); };
    $('b-zipall').onclick = zipAll;
    $('b-copyall').onclick = () => { const t = S.chapters.filter(c => c.result).map(c => c.result).join('\n'); if (!t) { alert('Chưa có kết quả.'); return; } VB.file.copy(t); };
    $('b-adv').onclick = () => VB.adv && VB.adv.open('ctx');
    $('b-bi').addEventListener('change', reformat);
    ['b-model', 'b-type', 'b-src', 'b-dst', 'b-conc', 'b-delay', 'b-width', 'b-skipsfx', 'b-style', 'b-slice', 'b-bi', 'b-fast']
      .forEach(id => { const e = $(id); if (e) e.addEventListener('change', saveCfg); });
    window.addEventListener('vbs:adv', () => { refreshCtx(); reformat(); });
    window.addEventListener('vbs:ctx', refreshCtx);
    window.addEventListener('beforeunload', e => { if (S.running) { e.preventDefault(); e.returnValue = ''; } });
  }

  loadCfg(); bind(); renderList(); renderResults(); setTimeout(refreshCtx, 50);
})();
