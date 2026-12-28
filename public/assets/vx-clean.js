/* =============================================================================
 * vx-clean.js — giao diện trang Xóa chữ (clean.html)
 * Cần: jszip.min.js, vb-models.js, vb-shared.js, vx-clean-core.js, vx-lama.js nạp trước.
 * Mỗi trang giữ ảnh gốc nguyên vẹn + danh sách vùng đã sửa; ảnh kết quả = gốc + các mảnh ghép.
 * ========================================================================== */
(function () {
  'use strict';
  const VB = window.VBS, C = window.VX.clean, L = window.VX.lama, $ = VB.$;
  const IMG_RE = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
  const CFG = 'vx_clean_cfg_v1', CFG_IDS = ['x-mode', 'x-gpu', 'x-model', 'x-think', 'x-prompt', 'x-page', 'x-flat', 'x-tight', 'x-clamp', 'x-hug'];
  const MAX_TRIES = 5, CONC = 2; // ảnh AI giữ dạng file nén để không tốn RAM khi làm cả chương;
  const S = { pages: [], cur: null, tool: 'brush', size: 36, zoom: 1, abort: null, uid: 0, peek: false };

  const setStatus = t => { $('x-status').textContent = t; };
  const setProg = p => { $('x-progress').style.width = p + '%'; };
  const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const ctx2 = c => c.getContext('2d', { willReadFrequently: true });
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const button = (text, fn, cls) => { const b = el('button', 'vbs-btn' + (cls ? ' ' + cls : ''), text); b.type = 'button'; b.onclick = fn; return b; };

  /* ============================== NẠP TRANG ============================== */
  function addPage(name, blob) {
    S.pages.push({ id: ++S.uid, name, blob, strokes: [], regions: [], w: 0, h: 0 });
  }
  async function addFiles(files) {
    const before = S.pages.length;
    for (const f of files) {
      if (/\.(zip|cbz)$/i.test(f.name)) {
        setStatus(`Đang đọc ${f.name}…`);
        try {
          const chs = await VB.zipToChapters(f);
          chs.forEach(c => c.pages.forEach(p => addPage((c.name === '(gốc)' ? '' : c.name.replace(/ \/ /g, '/') + '/') + p.name, p.blob)));
        } catch (e) { VB.toast(`${f.name}: ${e.message}`, 4000); }
      } else if (IMG_RE.test(f.name)) addPage(f.name, f);
    }
    if (S.pages.length === before) { setStatus('Không có ảnh nào trong file vừa chọn.'); return; }
    renderPages();
    if (!S.cur) await openPage(S.pages[before]); else refresh();
  }

  /** Giải mã ảnh gốc ra canvas đúng kích thước thật. */
  async function decode(page) {
    const bm = await createImageBitmap(page.blob), c = mkCanvas(bm.width, bm.height);
    ctx2(c).drawImage(bm, 0, 0); bm.close();
    page.w = c.width; page.h = c.height;
    return c;
  }
  function paintRegions(page, canvas) {
    const g = ctx2(canvas);
    page.regions.forEach(r => { if (r.patch && !r.off) g.drawImage(r.patch, r.at.x, r.at.y); });
    return canvas;
  }
  const base64 = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result.split(',')[1]); f.onerror = () => rej(f.error); f.readAsDataURL(b); });
  const cloneCanvas = c => { const o = mkCanvas(c.width, c.height); ctx2(o).drawImage(c, 0, 0); return o; };

  async function openPage(page) {
    const token = (openPage.t = (openPage.t || 0) + 1);
    let base;
    try { base = await decode(page); } catch (_) { VB.toast(`Không đọc được ảnh ${page.name}`, 4000); return; }
    if (token !== openPage.t) return;
    S.cur = page; S.base = base;
    const v = $('x-view'), m = $('x-mask');
    v.width = m.width = page.w; v.height = m.height = page.h;
    $('x-editor').hidden = false;
    fit(); drawMask(page, m); renderPages(); refresh();
  }

  function redraw() {
    if (!S.cur) return;
    const g = ctx2($('x-view'));
    g.drawImage(S.base, 0, 0);
    if (!S.peek) paintRegions(S.cur, $('x-view'));
    $('x-mask').style.visibility = S.peek ? 'hidden' : '';
  }

  /* ============================== MASK / CỌ ============================== */
  function drawStroke(g, s) {
    g.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    g.fillStyle = g.strokeStyle = '#e2483d';
    if (s.rect) { g.fillRect(s.rect[0], s.rect[1], s.rect[2], s.rect[3]); return; }
    g.lineCap = g.lineJoin = 'round'; g.lineWidth = s.size;
    const p = s.pts;
    g.beginPath(); g.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    if (p.length === 2) g.lineTo(p[0] + .01, p[1]);
    g.stroke();
  }
  function drawMask(page, canvas) {
    const g = ctx2(canvas);
    g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, canvas.width, canvas.height);
    page.strokes.forEach(s => drawStroke(g, s));
    return canvas;
  }
  function readMask(page) {
    const c = drawMask(page, mkCanvas(page.w, page.h)), d = ctx2(c).getImageData(0, 0, page.w, page.h).data, m = new Uint8Array(page.w * page.h);
    for (let p = 0; p < m.length; p++) m[p] = d[p * 4 + 3] > 127 ? 1 : 0;
    return m;
  }

  function bindBrush() {
    const m = $('x-mask');
    let st = null, start = null;
    const pos = e => { const r = m.getBoundingClientRect(); return [(e.clientX - r.left) * m.width / r.width, (e.clientY - r.top) * m.height / r.height].map(v => Math.round(v * 10) / 10); };
    m.addEventListener('pointerdown', e => {
      if (e.button || S.abort || !S.cur) return;
      e.preventDefault(); m.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      start = [x, y];
      st = S.tool === 'rect' ? { rect: [x, y, 0, 0] } : { pts: [x, y], size: S.size, erase: S.tool === 'erase' };
      if (st.pts) drawStroke(ctx2(m), st);
    });
    m.addEventListener('pointermove', e => {
      moveCursor(e);
      if (!st) return;
      const [x, y] = pos(e), g = ctx2(m);
      if (st.rect) {
        st.rect = [Math.min(x, start[0]), Math.min(y, start[1]), Math.abs(x - start[0]), Math.abs(y - start[1])];
        drawMask(S.cur, m); drawStroke(g, st);
      } else {
        const n = st.pts.length;
        drawStroke(g, { pts: [st.pts[n - 2], st.pts[n - 1], x, y], size: st.size, erase: st.erase });
        st.pts.push(x, y);
      }
    });
    const end = () => {
      if (!st) return;
      if (!st.rect || (st.rect[2] > 2 && st.rect[3] > 2)) S.cur.strokes.push(st);
      st = null; drawMask(S.cur, m); refresh();
    };
    m.addEventListener('pointerup', end); m.addEventListener('pointercancel', end);
    m.addEventListener('pointerleave', () => { $('x-cursor').hidden = true; });
  }
  function moveCursor(e) {
    const c = $('x-cursor'), box = $('x-stage').getBoundingClientRect(), d = S.size * S.zoom;
    c.hidden = S.tool === 'rect';
    c.style.width = c.style.height = d + 'px';
    c.style.left = e.clientX - box.left - d / 2 + 'px'; c.style.top = e.clientY - box.top - d / 2 + 'px';
  }
  function undo() { if (S.cur && !S.abort && S.cur.strokes.pop()) { drawMask(S.cur, $('x-mask')); refresh(); } }

  function setZoom(z) {
    if (!S.cur) return;
    S.zoom = Math.max(.05, Math.min(4, z));
    const st = $('x-stage');
    st.style.width = S.cur.w * S.zoom + 'px'; st.style.height = S.cur.h * S.zoom + 'px';
    $('x-zoom').textContent = Math.round(S.zoom * 100) + '%';
  }
  function fit() { setZoom(Math.min(1, ($('x-viewport').clientWidth - 18) / S.cur.w)); }

  /* ============================== TỰ TÌM CHỮ ============================== */
  const BOX_SCHEMA = { type: 'OBJECT', properties: { boxes: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'INTEGER' } } } }, required: ['boxes'] };
  async function detect(page, canvas, signal) {
    const tile = Math.min(page.h, Math.round(page.w * 1.6)), n = Math.ceil(page.h / tile), found = [];
    for (let k = 0; k < n; k++) {
      const h = Math.min(tile, page.h), y = n > 1 ? Math.round(k * (page.h - h) / (n - 1)) : 0, s = Math.min(1, 1600 / Math.max(page.w, h));
      const c = mkCanvas(Math.round(page.w * s), Math.round(h * s)), g = c.getContext('2d');
      g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, y, page.w, h, 0, 0, c.width, c.height);
      const r = await VB.gemini.call('', [
        { text: 'Detect every piece of lettering in this comic page: dialogue, captions and hand-drawn sound effects. Return one tight box per text block or per sound effect as [ymin, xmin, ymax, xmax] integers, scale 0-1000. Never box faces, objects or empty bubbles. JSON: {"boxes": [[ymin, xmin, ymax, xmax]]}' },
        { inline_data: { mime_type: 'image/jpeg', data: c.toDataURL('image/jpeg', .92).split(',')[1] } }
      ], { json: true, schema: BOX_SCHEMA, temperature: 0, signal });
      let boxes = [];
      try { boxes = JSON.parse(r.text.replace(/^```(?:json)?|```$/g, '')).boxes || []; } catch (_) { throw new Error('Gemini trả sai định dạng khung chữ'); }
      boxes.filter(b => Array.isArray(b) && b.length === 4 && b[2] > b[0] && b[3] > b[1]).forEach(b => {
        const x0 = Math.max(0, b[1] / 1000 * page.w - 4), y0 = Math.max(0, y + b[0] / 1000 * h - 4);
        found.push({ rect: [x0, y0, Math.min(page.w, b[3] / 1000 * page.w + 4) - x0, Math.min(page.h, y + b[2] / 1000 * h + 4) - y0] });
      });
    }
    page.strokes.push(...found);
    return found.length;
  }

  /* ============================== XÓA CHỮ ============================== */
  const isWeb = () => $('x-mode').value === 'web', isLama = () => $('x-mode').value === 'lama', isGpu = () => $('x-gpu').value === 'gpu';
  const opts = () => ({ model: $('x-model').value, think: $('x-think').value, style: $('x-prompt').value, page: $('x-page').checked, flat: $('x-flat').checked, tight: $('x-tight').checked, clampTone: $('x-clamp').checked, note: $('x-note').value.trim().slice(0, 500) });

  /** Chia nét cọ của trang thành: cụm nền phẳng (tô tại máy) và nhóm cần Gemini. */
  function plan(page, canvas) {
    const comps = C.components(readMask(page), page.w, page.h).filter(c => c.w * c.h >= 9);
    if (!comps.length) return { flat: [], ai: [] };
    const img = ctx2(canvas).getImageData(0, 0, page.w, page.h), flat = [], rest = [];
    comps.forEach(c => { const col = opts().flat && C.flatColor(img, c); if (col) flat.push({ c, col }); else rest.push(c); });
    return { flat, ai: isLama() ? L.plan(rest, page.w, page.h) : C.group(rest).map(g => ({ g, crop: C.cropFor(g, page.w, page.h) })) };
  }

  function cut(canvas, crop) {
    const c = mkCanvas(crop.w, crop.h), g = ctx2(c);
    g.fillStyle = '#fff'; g.fillRect(0, 0, crop.w, crop.h);
    g.drawImage(canvas, -crop.x, -crop.y);
    return c;
  }

  function flatRegion({ c, col }) {
    const R = 1, w = c.w + 2 * R, h = c.h + 2 * R, m = new Uint8Array(w * h);
    for (let y = 0; y < c.h; y++) m.set(c.mask.subarray(y * c.w, (y + 1) * c.w), (y + R) * w + R);
    const d = C.dilate(m, w, h, R), im = new ImageData(w, h);
    for (let p = 0; p < d.length; p++) if (d[p]) im.data.set([col[0], col[1], col[2], 255], p * 4);
    const patch = mkCanvas(w, h); ctx2(patch).putImageData(im, 0, 0);
    return { id: ++S.uid, kind: 'flat', crop: { x: c.x - R, y: c.y - R, w, h }, at: { x: c.x - R, y: c.y - R }, patch, status: 'ok', msg: 'Tô nền phẳng tại máy' };
  }

  /** Đọc file ảnh thành điểm ảnh đúng kích thước khung cắt. */
  async function pixels(blob, crop) {
    const bm = await createImageBitmap(blob), g = ctx2(mkCanvas(crop.w, crop.h));
    g.imageSmoothingQuality = 'high'; g.drawImage(bm, 0, 0, crop.w, crop.h); bm.close();
    return g.getImageData(0, 0, crop.w, crop.h);
  }

  /** Tính lại mảnh ghép từ kết quả đang chọn, không gọi API. */
  async function recompose(r) {
    const o = opts(), idx = r.idx, [org, ai] = await Promise.all([pixels(r.src, r.crop), pixels(r.tries[idx], r.crop)]);
    if (idx !== r.idx) return;
    const res = C.compose(org, ai, r.mask, { gray: r.gray, tight: o.tight, clampTone: o.clampTone });
    const b = r.box, patch = mkCanvas(b.w, b.h);
    ctx2(patch).putImageData(res.data, -b.x, -b.y);
    r.patch = patch; r.at = { x: r.crop.x + b.x, y: r.crop.y + b.y };
    r.status = res.warn ? 'warn' : 'ok';
    r.msg = res.warn || 'Đã vẽ lại' + (res.shift[0] || res.shift[1] ? ` · đã căn lệch ${res.shift.join(', ')} px` : '') + (res.tones ? ` · ép về ${res.tones} mức xám gốc` : '');
  }

  const promptFor = (r, usePage) => {
    const o = opts();
    return C.buildPrompt({
      style: o.style, note: o.note, gray: r.gray, hasPage: usePage, boxes: r.boxes.map(b => C.boxOf(b, r.crop)),
      where: usePage ? C.boxOf(r.crop, r.ref.view) : null
    });
  };
  /** Nhận một ảnh kết quả (từ API hoặc do người dùng dán) và ghép vào trang. */
  async function accept(r, blob) {
    r.tries.push(blob);
    if (r.tries.length > MAX_TRIES) r.tries.shift();
    r.idx = r.tries.length - 1; r.off = false;
    await recompose(r);
  }

  /* ---------- Chế độ miễn phí: chuyển ảnh qua lại với web Gemini bằng clipboard ---------- */
  let active = null; // khung vừa copy, để Ctrl+V dán đúng chỗ
  const copied = (r, what) => { active = r; VB.toast('Đã copy ' + what); renderRegions(); };
  async function copyPng(r, blob, what) {
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); copied(r, what); }
    catch (e) { VB.toast('Trình duyệt không cho copy ảnh: ' + e.message, 5000); }
  }
  async function copyPage(r) {
    const bm = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + r.ref.data)).blob()), c = mkCanvas(bm.width, bm.height);
    ctx2(c).drawImage(bm, 0, 0);
    await copyPng(r, await toBlob(c), 'ảnh cả trang');
  }
  async function copyPrompt(r) {
    const text = 'Generate an edited image.\n' + promptFor(r, opts().page) + `\nOutput aspect ratio: ${r.crop.ratio}.`;
    try { await navigator.clipboard.writeText(text); copied(r, 'prompt'); } catch (e) { VB.toast('Không copy được: ' + e.message, 5000); }
  }
  async function takeResult(r, blob) {
    if (S.abort) return;
    try {
      const bm = await createImageBitmap(blob), off = Math.abs(bm.width / bm.height / (r.crop.w / r.crop.h) - 1);
      bm.close();
      await accept(r, blob);
      if (off > .03) { r.status = 'warn'; r.msg = 'Ảnh dán vào khác tỉ lệ khung, có thể bị méo. Nên tạo lại'; }
      active = null; setStatus(r.status === 'warn' ? r.msg : 'Đã ghép kết quả vào trang.');
    } catch (e) { setStatus('Không đọc được ảnh vừa dán: ' + e.message); }
    redraw(); renderRegions(); renderPages();
  }
  async function pasteResult(r) {
    try {
      for (const it of await navigator.clipboard.read()) {
        const type = it.types.find(t => t.startsWith('image/'));
        if (type) return takeResult(r, await it.getType(type));
      }
      VB.toast('Clipboard chưa có ảnh. Hãy copy ảnh kết quả bên Gemini trước.', 4000);
    } catch (_) { active = r; renderRegions(); VB.toast('Trình duyệt chặn đọc clipboard. Bấm Ctrl+V hoặc dùng "Chọn file".', 5000); }
  }
  function fileResult(r) {
    const i = el('input'); i.type = 'file'; i.accept = 'image/*';
    i.onchange = () => { if (i.files[0]) takeResult(r, i.files[0]); };
    i.click();
  }

  async function runRegion(page, r, pageRef, signal) {
    const o = opts();
    r.status = 'run'; r.msg = 'Đang vẽ lại…'; if (page === S.cur) renderRegions();
    if (r.kind === 'lama') {
      try {
        const bm = await createImageBitmap(r.src), c = mkCanvas(r.crop.w, r.crop.h);
        ctx2(c).drawImage(bm, 0, 0); bm.close();
        await accept(r, await L.run({ canvas: c, mask: r.mask, crop: r.crop, gpu: isGpu(), signal, onProgress: (t, p) => { setStatus((r.head || '') + t); if (p !== undefined) setProg(p); } }));
      } catch (e) { r.status = 'err'; r.msg = e.message; }
      if (page === S.cur) { redraw(); renderRegions(); }
      return;
    }
    try {
      const images = [{ label: 'IMAGE 1 (edit this):', mime: 'image/png', data: await base64(r.src) }];
      const usePage = o.page && pageRef;
      if (usePage) images.push({ label: 'IMAGE 2 (reference only, never return this):', mime: 'image/jpeg', data: pageRef.data });
      const prompt = promptFor(r, !!usePage);
      const got = await C.request({ keys: VB.keys.load(), model: o.model, think: o.think, prompt, images, ratio: r.crop.ratio, size: r.crop.size, signal });
      await accept(r, new Blob([Uint8Array.from(atob(got.data), ch => ch.charCodeAt(0))], { type: got.mime }));
    } catch (e) {
      if (r.patch) { r.msg = 'Chạy lại lỗi, giữ kết quả cũ: ' + e.message; r.status = 'warn'; }
      else { r.status = 'err'; r.msg = e.message; }
    }
    if (page === S.cur) { redraw(); renderRegions(); }
  }

  /** Ảnh cả trang thu nhỏ để Gemini hiểu bối cảnh. Trang webtoon dài thì chỉ lấy đoạn quanh vùng sửa. */
  function pageRefFor(page, canvas, crop) {
    const h = Math.min(page.h, Math.round(page.w * 2.2)), y = Math.max(0, Math.min(page.h - h, Math.round(crop.y + crop.h / 2 - h / 2)));
    const s = Math.min(1, 1400 / Math.max(page.w, h)), c = mkCanvas(Math.round(page.w * s), Math.round(h * s)), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, y, page.w, h, 0, 0, c.width, c.height);
    return { data: c.toDataURL('image/jpeg', .9).split(',')[1], view: { x: 0, y, w: page.w, h } };
  }

  async function guard(fn) {
    if (S.abort) return;
    S.abort = new AbortController(); refresh();
    try { await fn(S.abort.signal); }
    catch (e) { setStatus('Lỗi: ' + e.message); }
    finally { S.abort = null; refresh(true); }
  }
  const needKey = () => { if (VB.keys.load().length) return false; VB.keyModal(); return true; };

  function run(pages) {
    pages = pages.filter(p => p.strokes.length);
    if (!pages.length) return;
    return guard(async signal => {
      let ok = 0, bad = 0, flat = 0, wait = 0;
      const web = isWeb(), lama = isLama();
      for (let k = 0; k < pages.length && !signal.aborted; k++) {
        const page = pages[k], head = pages.length > 1 ? `Trang ${k + 1}/${pages.length} · ` : '';
        setStatus(head + 'Đang phân tích vùng…');
        const canvas = page === S.cur ? cloneCanvas(S.base) : await decode(page);
        paintRegions(page, canvas);
        const { flat: fl, ai } = plan(page, canvas);
        if (ai.length && !web && !lama && needKey()) throw new Error('Chưa có API key.');
        const gray = C.isGray(ctx2(canvas).getImageData(0, 0, page.w, page.h));
        const jobs = await Promise.all(ai.map(async ({ g, crop }) => ({
          id: ++S.uid, kind: lama ? 'lama' : 'ai', crop, gray, mask: C.maskInCrop(g, crop), boxes: g.parts.map(({ x, y, w, h }) => ({ x, y, w, h })),
          box: { x: g.x - crop.x - 2, y: g.y - crop.y - 2, w: g.w + 4, h: g.h + 4 },
          src: await toBlob(cut(canvas, crop)), ref: lama ? null : pageRefFor(page, canvas, crop), tries: [], idx: -1, status: web ? 'manual' : 'wait', msg: web ? 'Chờ dán qua Gemini' : 'Đang chờ'
        })));
        page.regions.push(...fl.map(flatRegion), ...jobs); flat += fl.length;
        page.strokes = [];
        if (lama && $('x-hug').checked) jobs.forEach(r => { r.mask = L.tighten(ctx2(cut(canvas, r.crop)).getImageData(0, 0, r.crop.w, r.crop.h), r.mask); });
        if (page === S.cur) { drawMask(page, $('x-mask')); redraw(); renderRegions(); }
        if (web) { wait += jobs.length; renderPages(); continue; }
        const queue = jobs.slice(); let done = 0;
        const tick = () => { if (!lama) setStatus(`${head}Gemini đang vẽ lại ${done}/${jobs.length} khung…`); setProg((k + (jobs.length ? done / jobs.length : 1)) / pages.length * 100); };
        tick();
        await Promise.all(Array.from({ length: lama ? 1 : CONC }, async () => {
          for (let r; (r = queue.shift());) {
            if (signal.aborted) { r.status = 'err'; r.msg = 'Đã dừng, bấm Chạy lại'; continue; }
            r.head = `${head}Khung ${done + 1}/${jobs.length} · `;
            await runRegion(page, r, r.ref, signal);
            if (r.status === 'err') bad++; else ok++;
            done++; tick();
          }
        }));
        renderPages();
      }
      setProg(100);
      S.final = web ? (flat ? `Đã tô ${flat} chỗ nền phẳng. ` : '') + (wait ? `Có ${wait} khung chờ dán qua Gemini: làm theo các nút 1 → 2 → 3 ở danh sách bên dưới ảnh.` : 'Trang không cần Gemini.')
        : (signal.aborted ? 'Đã dừng. ' : '') + `Xong: ${ok} khung vẽ lại` + (flat ? `, ${flat} chỗ tô nền phẳng` : '') + (bad ? `, ${bad} khung lỗi (ảnh gốc ở đó giữ nguyên)` : '') + '.';
    });
  }

  const rerun = r => guard(async signal => {
    if (r.kind !== 'lama' && needKey()) return;
    setStatus('Đang chạy lại 1 khung…');
    await runRegion(S.cur, r, r.ref, signal);
    S.final = r.status === 'err' ? 'Lỗi: ' + r.msg : 'Đã chạy lại xong.';
  });

  /* ============================== XUẤT ============================== */
  const toBlob = c => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Không xuất được ảnh')), 'image/png'));
  const edited = p => p.regions.some(r => r.patch && !r.off);
  const pngName = n => n.replace(/\.[^./]+$/, '') + '.png';
  async function savePage() {
    const c = paintRegions(S.cur, cloneCanvas(S.base));
    VB.file.download(await toBlob(c), VB.file.safeName(pngName(S.cur.name.split('/').pop())));
  }
  const saveAll = () => guard(async signal => {
    const z = new JSZip(), used = new Set();
    for (let i = 0; i < S.pages.length; i++) {
      if (signal.aborted) { S.final = 'Đã dừng.'; return; }
      const p = S.pages[i];
      setStatus(`Đang gói ${i + 1}/${S.pages.length}…`); setProg((i + 1) / S.pages.length * 100);
      let name = edited(p) ? pngName(p.name) : p.name;
      for (let k = 2, base = name; used.has(name.toLowerCase()); k++) name = base.replace(/(\.[^./]+)$/, ` (${k})$1`);
      used.add(name.toLowerCase());
      z.file(name, edited(p) ? await toBlob(paintRegions(p, await decode(p))) : p.blob);
    }
    VB.file.download(await z.generateAsync({ type: 'blob', compression: 'STORE' }), 'visionbox-xoa-chu.zip');
    S.final = `Đã tải ${S.pages.length} trang (trang chưa sửa giữ nguyên file gốc).`;
  });

  /* ============================== HIỂN THỊ ============================== */
  function renderPages() {
    $('x-pages').replaceChildren(...S.pages.map(p => {
      const b = el('button', 'vbs-chapter vxc-pageitem'); b.type = 'button';
      b.setAttribute('aria-pressed', String(p === S.cur));
      const bad = p.regions.filter(r => r.status === 'err' || r.status === 'warn').length, todo = p.regions.filter(r => r.status === 'manual').length;
      b.append(el('span', 'vbs-chapter-name', p.name), el('span', 'vbs-hint',
        p.strokes.length ? 'có vùng chờ xóa' : todo ? `còn ${todo} khung chờ dán` : p.regions.length ? (bad ? `đã sửa, ${bad} khung cần xem lại` : '✔ đã sửa') : ''));
      b.onclick = () => { if (p !== S.cur) openPage(p); };
      return b;
    }));
  }

  function renderRegions() {
    const box = $('x-regions'), page = S.cur;
    if (!page || !page.regions.length) { box.replaceChildren(el('p', 'vbs-hint', 'Chưa có vùng nào được xóa trên trang này.')); return; }
    box.replaceChildren(...page.regions.slice().reverse().map(r => {
      const row = el('div', 'vxc-region' + (r === active ? ' active' : '') + (r.status === 'err' ? ' err' : r.status === 'warn' ? ' warn' : ''));
      const info = el('div', 'vxc-info'); info.append(el('b', '', r.kind === 'flat' ? 'Nền phẳng' : `${r.kind === 'lama' ? 'LaMa · khung' : 'Khung'} ${r.crop.w}×${r.crop.h}`), el('span', 'vbs-hint', r.msg));
      const act = el('div', 'vxc-act');
      const busy = !!S.abort, add = (t, fn, off) => { const b = button(t, fn); b.disabled = busy || !!off; act.append(b); };
      if (r.kind === 'lama' && !r.patch) add('↻ Thử lại', () => rerun(r));
      if (r.kind === 'ai') {
        if (r.tries.length > 1) {
          const go = d => async () => { r.idx += d; await recompose(r); redraw(); renderRegions(); };
          add('‹', go(-1), r.idx <= 0); act.append(el('span', 'vbs-hint', `${r.idx + 1}/${r.tries.length}`)); add('›', go(1), r.idx >= r.tries.length - 1);
        }
        if (isWeb()) {
          add('1. Copy ảnh', () => copyPng(r, r.src, 'ảnh khung'));
          if (opts().page) add('+ Cả trang', () => copyPage(r));
          add('2. Copy prompt', () => copyPrompt(r));
          add('3. Dán kết quả', () => pasteResult(r));
          add('Chọn file', () => fileResult(r));
        } else add(r.tries.length ? '↻ Chạy lại' : 'Chạy bằng API', () => rerun(r));
      }
      add('Xem', () => { const v = $('x-viewport'); v.scrollTo({ left: (r.crop.x + r.crop.w / 2) * S.zoom - v.clientWidth / 2, top: (r.crop.y + r.crop.h / 2) * S.zoom - v.clientHeight / 2, behavior: 'smooth' }); });
      if (r.patch) add(r.off ? 'Dùng lại' : 'Trả về gốc', () => { r.off = !r.off; redraw(); renderRegions(); });
      row.append(info, act);
      return row;
    }));
  }

  let costTimer;
  /** Cập nhật nút, ước tính số lượt gọi (tính trễ để không giật khi đang tô). */
  function refresh(keepStatus) {
    const busy = !!S.abort, has = !!S.cur, page = S.cur;
    const pend = S.pages.filter(p => p.strokes.length);
    $('x-run').disabled = busy || !has || !page.strokes.length;
    $('x-runall').disabled = busy || pend.length < 1; $('x-runall').textContent = `Xóa chữ mọi trang đã tô (${pend.length})`;
    $('x-detect').disabled = $('x-detectall').disabled = $('x-save').disabled = busy || !has;
    $('x-saveall').disabled = $('x-clear').disabled = busy || !S.pages.length;
    $('x-undo').disabled = $('x-wipe').disabled = busy || !has || !page.strokes.length;
    $('x-stop').disabled = !busy;
    const web = isWeb(), lama = isLama();
    $('x-api').hidden = web || lama; $('x-webhelp').hidden = !web; $('x-lamahelp').hidden = $('x-gpufield').hidden = $('x-hugfield').hidden = !lama;
    $('x-notefield').hidden = $('x-pagefield').hidden = $('x-promptfield').hidden = lama;
    document.querySelectorAll('.vxc-tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === S.tool)));
    redraw(); renderRegions(); renderPages();
    if (busy) return;
    if (S.final) { setStatus(S.final); S.final = ''; } else if (!keepStatus) setStatus(has ? 'Tô lên phần chữ cần xóa.' : 'Chưa có ảnh nào.');
    clearTimeout(costTimer); $('x-cost').textContent = '';
    if (has && page.strokes.length) costTimer = setTimeout(() => {
      if (S.abort || page !== S.cur) return;
      const { flat, ai } = plan(page, $('x-view')), M = C.MODELS.find(m => m.id === $('x-model').value);
      const usd = ai.reduce((s, a) => s + (M.price[a.crop.size] || M.price['1K']), 0);
      const sec = isLama() ? L.estimate(ai.map(a => a.crop), isGpu()) : 0;
      $('x-cost').textContent = isLama() ? `Trang này: ${ai.length} khung chạy LaMa` + (ai.length && sec ? ` ≈ ${sec < 90 ? Math.ceil(sec) + ' giây' : Math.ceil(sec / 60) + ' phút'} trên máy này` : '') + (flat.length ? ` · ${flat.length} chỗ tô ngay` : '')
        : isWeb() ? `Trang này: ${ai.length} khung cần dán qua Gemini` + (flat.length ? ` · ${flat.length} chỗ tô tại máy` : '')
        : `Trang này: ${ai.length} lượt gọi Gemini` + (ai.length ? ` ≈ $${usd.toFixed(2)} + phí suy luận` : '') + (flat.length ? ` · ${flat.length} chỗ tô miễn phí tại máy` : '');
    }, 350);
  }

  /* ============================== SỰ KIỆN ============================== */
  function bind() {
    C.MODELS.forEach(m => { const o = el('option', '', m.label); o.value = m.id; $('x-model').append(o); });
    try {
      const c = JSON.parse(localStorage.getItem(CFG) || '{}');
      CFG_IDS.forEach(id => { const e = $(id); if (c[id] === undefined) return; if (e.type === 'checkbox') e.checked = !!c[id]; else if ([...e.options].some(o => o.value === c[id])) e.value = c[id]; });
    } catch (_) {}
    CFG_IDS.forEach(id => $(id).addEventListener('change', async () => {
      const c = {}; CFG_IDS.forEach(k => { const e = $(k); c[k] = e.type === 'checkbox' ? e.checked : e.value; });
      try { localStorage.setItem(CFG, JSON.stringify(c)); } catch (_) {}
      if ((id === 'x-tight' || id === 'x-clamp') && !S.abort) for (const p of S.pages) for (const r of p.regions) if (r.tries && r.tries.length) await recompose(r);
      refresh();
    }));

    $('x-files').onchange = e => { const f = Array.from(e.target.files); e.target.value = ''; addFiles(f); };
    const d = $('x-drop');
    ['dragenter', 'dragover'].forEach(t => d.addEventListener(t, e => { e.preventDefault(); d.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(t => d.addEventListener(t, e => { e.preventDefault(); d.classList.remove('over'); }));
    d.addEventListener('drop', e => addFiles(Array.from(e.dataTransfer.files)));

    document.querySelectorAll('.vxc-tool').forEach(b => { b.onclick = () => { S.tool = b.dataset.tool; refresh(true); }; });
    $('x-size').oninput = e => { S.size = +e.target.value; };
    $('x-undo').onclick = undo;
    $('x-wipe').onclick = () => { S.cur.strokes = []; drawMask(S.cur, $('x-mask')); refresh(); };
    $('x-zin').onclick = () => setZoom(S.zoom * 1.25); $('x-zout').onclick = () => setZoom(S.zoom / 1.25); $('x-fit').onclick = () => S.cur && fit();
    $('x-viewport').addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); setZoom(S.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)); } }, { passive: false });
    const peek = on => { if (S.peek !== on) { S.peek = on; redraw(); } };
    $('x-peek').addEventListener('pointerdown', () => peek(true));
    ['pointerup', 'pointercancel', 'blur'].forEach(t => window.addEventListener(t, () => peek(false)));
    document.addEventListener('keydown', e => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
      else if (e.key === '[' || e.key === ']') { S.size = Math.max(4, Math.min(200, S.size + (e.key === ']' ? 6 : -6))); $('x-size').value = S.size; }
    });

    document.addEventListener('paste', e => {
      const f = Array.from(e.clipboardData.files).find(x => x.type.startsWith('image/'));
      if (!f || !isWeb() || !S.cur) return;
      const r = S.cur.regions.includes(active) ? active : S.cur.regions.filter(x => x.status === 'manual').length === 1 ? S.cur.regions.find(x => x.status === 'manual') : null;
      if (r) { e.preventDefault(); takeResult(r, f); } else VB.toast('Có nhiều khung: bấm "3. Dán kết quả" ở đúng khung cần dán.', 4000);
    });
    $('x-run').onclick = () => run([S.cur]);
    $('x-runall').onclick = () => run(S.pages);
    const detectPages = pages => { if (needKey()) return; return guard(async signal => {
      let n = 0;
      for (let i = 0; i < pages.length; i++) {
        setStatus(`Đang tìm chữ ${i + 1}/${pages.length}…`); setProg((i + 1) / pages.length * 100);
        const p = pages[i], c = p === S.cur ? cloneCanvas(S.base) : await decode(p);
        n += await detect(p, paintRegions(p, c), signal);
        if (p === S.cur) drawMask(p, $('x-mask'));
      }
      S.final = n ? `Đã khoanh ${n} chỗ có chữ. Kiểm tra, dùng tẩy bỏ chỗ không muốn xóa rồi chạy.` : 'Không tìm thấy chữ nào.';
    }); };
    $('x-detect').onclick = () => detectPages([S.cur]);
    $('x-detectall').onclick = () => detectPages(S.pages.filter(p => !p.strokes.length && !p.regions.length));
    $('x-stop').onclick = () => { if (S.abort) { S.abort.abort(); setStatus('Đang dừng…'); } };
    $('x-save').onclick = () => savePage().catch(e => setStatus('Lỗi: ' + e.message));
    $('x-saveall').onclick = saveAll;
    $('x-clear').onclick = () => { if (!confirm('Bỏ tất cả trang và kết quả chưa tải?')) return; S.pages = []; S.cur = S.base = null; $('x-editor').hidden = true; refresh(); };
    window.addEventListener('beforeunload', e => { if (S.abort || S.pages.some(p => p.regions.length)) { e.preventDefault(); e.returnValue = ''; } });
    bindBrush();
  }

  VB.clean = { state: S, get running() { return !!S.abort; } };
  bind(); refresh();
})();
