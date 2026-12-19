/* =============================================================================
 * vx-typeset.js — Tab "Chèn chữ" tự động (chạy 100% trên trình duyệt)
 * Ý tưởng tham khảo: https://github.com/lilyzono-world/lilyzono (Apache-2.0)
 *   (phát hiện vùng chữ → xoá chữ bằng màu giấy → đặt chữ vừa khung).
 * Phiên bản này viết lại nhẹ, không cần WASM/ONNX, cải tiến logic:
 *   1. Bóng thoại = vùng trắng liên thông; chữ gốc = "lỗ" bên trong vùng đó.
 *   2. Xoá chữ bằng đúng màu giấy trung bình của bóng (chỉ trong bóng, không lem tranh).
 *   3. Bố cục chữ THEO HÌNH DẠNG BÓNG: mỗi dòng lấy độ rộng thực tế của bóng tại
 *      đúng độ cao đó và canh giữa theo dòng; nhị phân tìm cỡ chữ lớn nhất vừa khít,
 *      căn giữa theo chiều dọc (2 lượt) → bóng tròn/elip không bị tràn mép.
 *   4. Khung thủ công: tự lấy màu giấy ở viền để xoá chữ, tuỳ chọn viền trắng.
 * ========================================================================== */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAX_SIDE = 3000;
  const S = { pages: [], cur: -1, sel: null, drag: null, raf: 0, uid: 1 };

  const el = {
    file: $('ts-file'), list: $('ts-list'), canvas: $('ts-canvas'), view: $('ts-view'), empty: $('ts-empty'),
    status: $('ts-status'), detect: $('ts-detect'), detectAll: $('ts-detect-all'), refit: $('ts-refit'),
    png: $('ts-png'), zip: $('ts-zip'), paste: $('ts-paste'), order: $('ts-order'), apply: $('ts-apply'),
    font: $('ts-font'), weight: $('ts-weight'), lh: $('ts-lh'), maxfs: $('ts-maxfs'),
    sel: $('ts-sel'), selno: $('ts-selno'), text: $('ts-text'), fs: $('ts-fs'), color: $('ts-color'),
    stroke: $('ts-stroke'), erase: $('ts-erase'), del: $('ts-del')
  };
  const ctx = el.canvas.getContext('2d');
  const page = () => S.pages[S.cur] || null;
  const say = t => { el.status.textContent = t; };
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

  /* ---------------------------- NẠP ẢNH ---------------------------- */
  async function addFiles(files) {
    const imgs = [...files].filter(f => /^image\//.test(f.type)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const f of imgs) {
      try {
        const bmp = await createImageBitmap(f);
        const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
        const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
        const orig = mk(w, h);
        orig.getContext('2d').drawImage(bmp, 0, 0, w, h);
        bmp.close && bmp.close();
        const th = mk(120, Math.max(1, Math.round(120 * h / w)));
        th.getContext('2d').drawImage(orig, 0, 0, th.width, th.height);
        S.pages.push({ name: f.name, w, h, orig, thumb: th.toDataURL('image/jpeg', .6), regions: [] });
      } catch (e) { say('Không đọc được ' + f.name); }
    }
    if (S.cur < 0 && S.pages.length) S.cur = 0;
    S.sel = null; refreshAll();
  }

  /* ---------------------------- PHÁT HIỆN BÓNG THOẠI ---------------------------- */
  function detect(p) {
    const { w, h } = p, n = w * h;
    const data = p.orig.getContext('2d').getImageData(0, 0, w, h).data;
    const luma = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) luma[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    const white = new Uint8Array(n);
    // ngưỡng thích ứng: giấy trắng ~ percentile cao nhưng không thấp hơn 170
    for (let i = 0; i < n; i++) white[i] = luma[i] >= 200 ? 1 : 0;
    const lab = new Int32Array(n);
    const stack = new Int32Array(n);
    const found = [];
    let id = 0;
    const minA = Math.max(500, n * 0.0004), maxA = n * 0.3;
    for (let s = 0; s < n; s++) {
      if (!white[s] || lab[s]) continue;
      id++; let sp = 0, area = 0; stack[sp++] = s; lab[s] = id;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      while (sp) {
        const q = stack[--sp]; const y = (q / w) | 0, x = q - y * w; area++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && white[q - 1] && !lab[q - 1]) { lab[q - 1] = id; stack[sp++] = q - 1; }
        if (x < w - 1 && white[q + 1] && !lab[q + 1]) { lab[q + 1] = id; stack[sp++] = q + 1; }
        if (y > 0 && white[q - w] && !lab[q - w]) { lab[q - w] = id; stack[sp++] = q - w; }
        if (y < h - 1 && white[q + w] && !lab[q + w]) { lab[q + w] = id; stack[sp++] = q + w; }
      }
      if (area < minA || area > maxA) continue;
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw > w * 0.92 && bh > h * 0.92) continue;
      if (area / (bw * bh) < 0.4) continue;           // loại vùng méo/lan rộng
      if (bw < 24 || bh < 24) continue;
      found.push({ id, x0, y0, bw, bh, area });
    }
    const regions = [];
    for (const c of found) {
      const { bw, bh } = c;
      // 1) "bên ngoài" = pixel không thuộc bóng, nối được với viền bbox
      const outside = new Uint8Array(bw * bh);
      const inC = (x, y) => lab[(c.y0 + y) * w + c.x0 + x] === c.id;
      const st = []; const push = (x, y) => { const k = y * bw + x; if (!outside[k] && !inC(x, y)) { outside[k] = 1; st.push(k); } };
      for (let x = 0; x < bw; x++) { push(x, 0); push(x, bh - 1); }
      for (let y = 0; y < bh; y++) { push(0, y); push(bw - 1, y); }
      while (st.length) {
        const k = st.pop(); const y = (k / bw) | 0, x = k - y * bw;
        if (x > 0) push(x - 1, y); if (x < bw - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < bh - 1) push(x, y + 1);
      }
      // 2) mask lấp đầy + mask chữ (lỗ)
      const fill = new Uint8Array(bw * bh), hole = new Uint8Array(bw * bh);
      let holeN = 0, fillN = 0, hx0 = bw, hy0 = bh, hx1 = 0, hy1 = 0, sr = 0, sg = 0, sb = 0, sn = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        const k = y * bw + x;
        if (outside[k]) continue;
        fill[k] = 1; fillN++;
        if (inC(x, y)) { const j = ((c.y0 + y) * w + c.x0 + x) * 4; sr += data[j]; sg += data[j + 1]; sb += data[j + 2]; sn++; }
        else { hole[k] = 1; holeN++; if (x < hx0) hx0 = x; if (x > hx1) hx1 = x; if (y < hy0) hy0 = y; if (y > hy1) hy1 = y; }
      }
      const ratio = holeN / fillN;
      if (holeN < 30 || ratio > 0.65 || ratio < 0.012) continue;      // không có chữ / chỉ là mảng tranh
      // 3) giãn mask chữ 2px (xoá cả viền răng cưa)
      const er = dilate(hole, bw, bh, 2, fill);
      const paper = [Math.round(sr / sn), Math.round(sg / sn), Math.round(sb / sn)];
      // 4) bản vá: chỉ vẽ pixel chữ bằng màu giấy
      const patch = mk(bw, bh), pc = patch.getContext('2d'), pd = pc.createImageData(bw, bh);
      for (let k = 0; k < bw * bh; k++) if (er[k]) { const j = k * 4; pd.data[j] = paper[0]; pd.data[j + 1] = paper[1]; pd.data[j + 2] = paper[2]; pd.data[j + 3] = 255; }
      pc.putImageData(pd, 0, 0);
      // 5) độ rộng bóng theo từng dòng quanh tâm
      let cxs = 0, cxn = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (fill[y * bw + x]) { cxs += x; cxn++; }
      const cx = Math.round(cxs / cxn);
      const rowL = new Int16Array(bh).fill(-1), rowR = new Int16Array(bh).fill(-1);
      for (let y = 0; y < bh; y++) {
        let xx = cx; if (!fill[y * bw + xx]) { let d = 1; while (d < bw && !(fill[y * bw + Math.max(0, xx - d)] || fill[y * bw + Math.min(bw - 1, xx + d)])) d++; xx = fill[y * bw + Math.max(0, xx - d)] ? Math.max(0, xx - d) : Math.min(bw - 1, xx + d); if (!fill[y * bw + xx]) continue; }
        let l = xx, r = xx; while (l > 0 && fill[y * bw + l - 1]) l--; while (r < bw - 1 && fill[y * bw + r + 1]) r++;
        rowL[y] = l; rowR[y] = r;
      }
      const luma0 = paper[0] * 0.3 + paper[1] * 0.59 + paper[2] * 0.11;
      regions.push({
        uid: S.uid++, x: c.x0, y: c.y0, w: bw, h: bh, text: '', fs: 0, auto: true, erase: true, stroke: false,
        color: luma0 < 110 ? '#ffffff' : '#000000', patch, rowL, rowR, paper,
        tb: { x: hx0, y: hy0, w: hx1 - hx0 + 1, h: hy1 - hy0 + 1 }
      });
    }
    sortRegions(regions, el.order.value);
    return regions;
  }
  function dilate(src, w, h, r, limit) {
    let cur = src;
    for (let it = 0; it < r; it++) {
      const nx = new Uint8Array(cur);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const k = y * w + x; if (nx[k] || (limit && !limit[k])) continue;
        if ((x > 0 && cur[k - 1]) || (x < w - 1 && cur[k + 1]) || (y > 0 && cur[k - w]) || (y < h - 1 && cur[k + w]) ||
          (x > 0 && y > 0 && cur[k - w - 1]) || (x < w - 1 && y > 0 && cur[k - w + 1]) || (x > 0 && y < h - 1 && cur[k + w - 1]) || (x < w - 1 && y < h - 1 && cur[k + w + 1])) nx[k] = 1;
      }
      cur = nx;
    }
    return cur;
  }
  // Thứ tự đọc: gom theo "hàng" (chồng lấp dọc), trong hàng sắp theo trái/phải
  function sortRegions(rs, dir) {
    rs.sort((a, b) => a.y - b.y);
    const rows = [];
    for (const r of rs) {
      const cy = r.y + r.h / 2;
      const row = rows.find(o => cy > o.t && cy < o.b + 0.0001 && (cy - o.mid) < Math.max(o.hh, r.h) * 0.6);
      if (row) { row.items.push(r); row.t = Math.min(row.t, r.y); row.b = Math.max(row.b, r.y + r.h); row.mid = (row.t + row.b) / 2; row.hh = Math.max(row.hh, r.h); }
      else rows.push({ items: [r], t: r.y, b: r.y + r.h, mid: cy, hh: r.h });
    }
    rows.sort((a, b) => a.t - b.t);
    rs.length = 0;
    for (const row of rows) { row.items.sort((a, b) => dir === 'rtl' ? (b.x + b.w) - (a.x + a.w) : a.x - b.x); rs.push(...row.items); }
  }

  /* ---------------------------- KHUNG THỦ CÔNG ---------------------------- */
  function manualPatch(p, r) {
    const bw = r.w, bh = r.h, od = p.orig.getContext('2d');
    const pad = 3, rx = Math.max(0, r.x - pad), ry = Math.max(0, r.y - pad);
    const rw = Math.min(p.w - rx, bw + pad * 2), rh = Math.min(p.h - ry, bh + pad * 2);
    const img = od.getImageData(rx, ry, rw, rh).data;
    const vals = [];
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
      if (x < pad || y < pad || x >= rw - pad || y >= rh - pad) { const j = (y * rw + x) * 4; vals.push([img[j], img[j + 1], img[j + 2]]); }
    }
    const med = i => { const a = vals.map(v => v[i]).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 255; };
    const paper = [med(0), med(1), med(2)];
    const pl = paper[0] * 0.3 + paper[1] * 0.59 + paper[2] * 0.11;
    const inner = od.getImageData(r.x, r.y, bw, bh).data;
    const patch = mk(bw, bh), pc = patch.getContext('2d'), pd = pc.createImageData(bw, bh);
    const m = new Uint8Array(bw * bh);
    for (let k = 0; k < bw * bh; k++) { const j = k * 4; const l = inner[j] * 0.3 + inner[j + 1] * 0.59 + inner[j + 2] * 0.11; if (Math.abs(l - pl) > 45) m[k] = 1; }
    const d = dilate(m, bw, bh, 2);
    for (let k = 0; k < bw * bh; k++) if (d[k]) { const j = k * 4; pd.data[j] = paper[0]; pd.data[j + 1] = paper[1]; pd.data[j + 2] = paper[2]; pd.data[j + 3] = 255; }
    pc.putImageData(pd, 0, 0);
    r.patch = patch; r.paper = paper; r.rowL = r.rowR = null;
  }

  /* ---------------------------- BỐ CỤC CHỮ ---------------------------- */
  const fontStr = (size) => `${el.weight.value} ${size}px ${el.font.value}, "Be Vietnam Pro", Arial, sans-serif`;
  function rangeAt(r, y0, y1) {
    const pad = Math.max(3, r.w * 0.04);
    if (!r.rowL) return [pad, r.w - pad];
    let L = -1, R = 1e9;
    for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(r.h - 1, Math.ceil(y1)); y++) {
      if (r.rowL[y] < 0) return [0, 0];
      L = Math.max(L, r.rowL[y]); R = Math.min(R, r.rowR[y]);
    }
    if (L < 0 || R <= L) return [0, 0];
    const m = Math.max(3, (R - L) * 0.05);
    return [L + m, R - m];
  }
  function tryLayout(r, size, oy, lhK) {
    ctx.font = fontStr(size);
    const lh = size * lhK, lines = []; let y = oy;
    const paras = r.text.split(/\n/);
    for (const para of paras) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (!words.length) { y += lh * 0.5; continue; }
      let i = 0;
      while (i < words.length) {
        if (y + lh > r.h + 0.5) return null;
        const [L, R] = rangeAt(r, y, y + lh), avail = R - L;
        if (avail < size * 1.2) return null;
        let cur = '';
        while (i < words.length) {
          const t = cur ? cur + ' ' + words[i] : words[i];
          if (ctx.measureText(t).width <= avail) { cur = t; i++; }
          else if (!cur) { // từ quá dài → bẻ theo ký tự
            let k = words[i].length; while (k > 1 && ctx.measureText(words[i].slice(0, k) + '-').width > avail) k--;
            if (k >= words[i].length) { cur = words[i]; i++; } else { cur = words[i].slice(0, k) + '-'; words[i] = words[i].slice(k); }
            break;
          } else break;
        }
        lines.push({ t: cur, cx: (L + R) / 2, y: y + lh / 2 });
        y += lh;
      }
    }
    return { lines, used: y - oy, size, lh };
  }
  function layout(r) {
    const lhK = parseFloat(el.lh.value) || 1.1;
    if (!r.text.trim()) return null;
    const run = size => { const a = tryLayout(r, size, 0, lhK); if (!a) return null; const oy = Math.max(0, (r.h - a.used) / 2); return tryLayout(r, size, oy, lhK) || a; };
    if (r.fs > 0) return run(r.fs) || forceLayout(r, r.fs, lhK);
    let lo = 8, hi = Math.min(Math.floor(r.h), +el.maxfs.value || 48), best = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; const a = run(mid); if (a) { best = a; lo = mid + 1; } else hi = mid - 1; }
    return best || forceLayout(r, 8, lhK);
  }
  // không vừa: vẫn xếp (có thể tràn) để người dùng thấy và chỉnh tay
  function forceLayout(r, size, lhK) {
    ctx.font = fontStr(size); const lh = size * lhK, lines = [];
    let y = 0; const [L, R] = [Math.max(3, r.w * 0.04), r.w - Math.max(3, r.w * 0.04)];
    for (const para of r.text.split(/\n/)) {
      let cur = '';
      for (const wd of para.split(/\s+/).filter(Boolean)) { const t = cur ? cur + ' ' + wd : wd; if (ctx.measureText(t).width > R - L && cur) { lines.push({ t: cur, cx: (L + R) / 2, y: y + lh / 2 }); y += lh; cur = wd; } else cur = t; }
      if (cur) { lines.push({ t: cur, cx: (L + R) / 2, y: y + lh / 2 }); y += lh; }
    }
    const oy = (r.h - y) / 2; lines.forEach(l => l.y += oy);
    return { lines, used: y, size, lh };
  }

  /* ---------------------------- VẼ ---------------------------- */
  function paintPage(c, p, overlay) {
    c.drawImage(p.orig, 0, 0);
    for (const r of p.regions) if (r.erase && r.patch) c.drawImage(r.patch, r.x, r.y);
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    for (const r of p.regions) {
      const L = layout(r); r._lay = L;
      if (!L) continue;
      c.font = fontStr(L.size);
      c.save(); c.translate(r.x, r.y);
      for (const ln of L.lines) {
        if (r.stroke) { c.lineWidth = Math.max(2, L.size * 0.2); c.strokeStyle = '#fff'; c.strokeText(ln.t, ln.cx, ln.y); }
        c.fillStyle = r.color; c.fillText(ln.t, ln.cx, ln.y);
      }
      c.restore();
    }
    if (overlay) {
      const k = Math.max(1, p.w / (el.canvas.clientWidth || p.w));
      p.regions.forEach((r, i) => {
        const on = r === S.sel;
        c.lineWidth = (on ? 2.5 : 1.5) * k; c.strokeStyle = on ? '#e2483d' : 'rgba(226,72,61,.55)';
        c.setLineDash(on ? [] : [6 * k, 4 * k]); c.strokeRect(r.x, r.y, r.w, r.h); c.setLineDash([]);
        c.fillStyle = '#e2483d'; c.font = `700 ${11 * k}px sans-serif`; c.textAlign = 'left'; c.textBaseline = 'top';
        const tag = String(i + 1), tw = c.measureText(tag).width + 8 * k;
        c.fillRect(r.x, r.y, tw, 15 * k); c.fillStyle = '#fff'; c.fillText(tag, r.x + 4 * k, r.y + 2 * k);
        if (on) { c.fillStyle = '#e2483d'; c.fillRect(r.x + r.w - 5 * k, r.y + r.h - 5 * k, 10 * k, 10 * k); }
      });
    }
  }
  function render() {
    S.raf = 0; const p = page(); if (!p) return;
    if (el.canvas.width !== p.w || el.canvas.height !== p.h) { el.canvas.width = p.w; el.canvas.height = p.h; }
    ctx.clearRect(0, 0, p.w, p.h);
    paintPage(ctx, p, true);
  }
  const redraw = () => { if (!S.raf) S.raf = requestAnimationFrame(render); };

  /* ---------------------------- UI ---------------------------- */
  function refreshAll() {
    const p = page(); const has = !!p;
    el.empty.hidden = has; el.canvas.hidden = !has;
    [el.detect, el.detectAll, el.refit, el.png, el.zip, el.apply].forEach(b => b.disabled = !has);
    el.list.innerHTML = '';
    S.pages.forEach((pg, i) => {
      const d = document.createElement('div'); d.className = 'ts-thumb' + (i === S.cur ? ' on' : '');
      d.innerHTML = `<img alt="" src="${pg.thumb}"><span>${i + 1}</span>`;
      d.onclick = () => { S.cur = i; S.sel = null; refreshAll(); };
      el.list.appendChild(d);
    });
    syncSel();
    if (p) { say(`${p.name} · ${p.w}×${p.h} · ${p.regions.length} khung`); render(); }
  }
  function syncSel() {
    const r = S.sel; el.sel.hidden = !r; if (!r) return;
    const p = page(); el.selno.textContent = '#' + (p.regions.indexOf(r) + 1);
    el.text.value = r.text; el.fs.value = r.fs; el.color.value = r.color; el.stroke.checked = r.stroke; el.erase.checked = r.erase;
  }
  el.file.onchange = () => { addFiles(el.file.files); el.file.value = ''; };
  ['dragover', 'dragenter'].forEach(ev => el.view.addEventListener(ev, e => { e.preventDefault(); el.view.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => el.view.addEventListener(ev, e => { e.preventDefault(); el.view.classList.remove('drag'); }));
  el.view.addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

  function runDetect(p) { p.regions = detect(p); }
  el.detect.onclick = () => { const p = page(); say('Đang phát hiện…'); setTimeout(() => { runDetect(p); S.sel = null; refreshAll(); say(`Tìm thấy ${p.regions.length} bóng thoại. Dán bản dịch ở cột phải.`); }, 20); };
  el.detectAll.onclick = () => {
    say('Đang phát hiện tất cả trang…');
    let i = 0; const step = () => { if (i >= S.pages.length) { S.sel = null; refreshAll(); say('Xong tất cả trang.'); return; } runDetect(S.pages[i++]); say(`Đang xử lý ${i}/${S.pages.length}…`); setTimeout(step, 10); };
    setTimeout(step, 20);
  };
  el.refit.onclick = () => { page().regions.forEach(r => { r.fs = 0; }); syncSel(); redraw(); };
  [el.font, el.weight, el.lh, el.maxfs].forEach(e => e.addEventListener('input', redraw));

  el.apply.onclick = () => {
    const p = page(); if (!p) return;
    const lines = el.paste.value.split(/\r?\n/).map(s => s.replace(/^\s*\d+\s*[.)\]:\-–]\s*/, '').trim()).filter(Boolean);
    if (!p.regions.length) { say('Chưa có khung — bấm “Tự động phát hiện” trước.'); return; }
    sortRegions(p.regions, el.order.value);
    p.regions.forEach((r, i) => { r.text = lines[i] || ''; r.fs = 0; });
    syncSel(); redraw();
    say(lines.length > p.regions.length ? `Có ${lines.length} dòng nhưng chỉ ${p.regions.length} khung — ${lines.length - p.regions.length} dòng thừa.` : `Đã chèn ${lines.length}/${p.regions.length} khung.`);
  };
  el.text.oninput = () => { if (S.sel) { S.sel.text = el.text.value; redraw(); } };
  el.fs.oninput = () => { if (S.sel) { S.sel.fs = Math.max(0, +el.fs.value || 0); redraw(); } };
  el.color.oninput = () => { if (S.sel) { S.sel.color = el.color.value; redraw(); } };
  el.stroke.onchange = () => { if (S.sel) { S.sel.stroke = el.stroke.checked; redraw(); } };
  el.erase.onchange = () => { if (S.sel) { S.sel.erase = el.erase.checked; redraw(); } };
  el.del.onclick = () => { const p = page(); if (S.sel && p) { p.regions.splice(p.regions.indexOf(S.sel), 1); S.sel = null; refreshAll(); } };
  document.addEventListener('keydown', e => { if ((e.key === 'Delete') && S.sel && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) el.del.onclick(); });

  /* ---------------------------- CHUỘT: chọn / kéo / đổi cỡ / vẽ khung ---------------------------- */
  function pos(e) { const b = el.canvas.getBoundingClientRect(); return { x: (e.clientX - b.left) * el.canvas.width / b.width, y: (e.clientY - b.top) * el.canvas.height / b.height, k: el.canvas.width / b.width }; }
  const hit = (r, q) => q.x >= r.x && q.x <= r.x + r.w && q.y >= r.y && q.y <= r.y + r.h;
  el.canvas.addEventListener('pointerdown', e => {
    const p = page(); if (!p) return; const q = pos(e);
    el.canvas.setPointerCapture(e.pointerId);
    if (S.sel && Math.abs(q.x - (S.sel.x + S.sel.w)) < 12 * q.k && Math.abs(q.y - (S.sel.y + S.sel.h)) < 12 * q.k) { S.drag = { mode: 'size', r: S.sel, q }; return; }
    const r = [...p.regions].reverse().find(r => hit(r, q));
    if (r) { S.sel = r; S.drag = { mode: 'move', r, q, ox: r.x, oy: r.y }; syncSel(); redraw(); return; }
    S.sel = null; S.drag = { mode: 'new', q, nr: null }; syncSel(); redraw();
  });
  el.canvas.addEventListener('pointermove', e => {
    const d = S.drag; if (!d) return; const p = page(), q = pos(e);
    if (d.mode === 'move') { d.r.x = Math.round(Math.min(p.w - d.r.w, Math.max(0, d.ox + q.x - d.q.x))); d.r.y = Math.round(Math.min(p.h - d.r.h, Math.max(0, d.oy + q.y - d.q.y))); }
    else if (d.mode === 'size') { d.r.w = Math.max(30, Math.round(Math.min(p.w - d.r.x, q.x - d.r.x))); d.r.h = Math.max(30, Math.round(Math.min(p.h - d.r.y, q.y - d.r.y))); d.r.rowL = d.r.rowR = null; d.r.patch = null; d.r.dirty = true; }
    else if (d.mode === 'new') {
      const x = Math.max(0, Math.min(d.q.x, q.x)), y = Math.max(0, Math.min(d.q.y, q.y));
      const w = Math.min(p.w - x, Math.abs(q.x - d.q.x)), h = Math.min(p.h - y, Math.abs(q.y - d.q.y));
      if (!d.nr && w > 8 && h > 8) { d.nr = { uid: S.uid++, x, y, w, h, text: '', fs: 0, erase: true, stroke: true, color: '#000000', patch: null, rowL: null, rowR: null }; p.regions.push(d.nr); S.sel = d.nr; }
      if (d.nr) { Object.assign(d.nr, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }); }
    }
    redraw();
  });
  const endDrag = () => {
    const d = S.drag; S.drag = null; if (!d) return; const p = page();
    const r = d.mode === 'new' ? d.nr : (d.mode === 'size' ? d.r : null);
    if (r) { if (r.w < 20 || r.h < 20) { p.regions.splice(p.regions.indexOf(r), 1); S.sel = null; } else manualPatch(p, r); refreshAll(); } else syncSel();
  };
  el.canvas.addEventListener('pointerup', endDrag);
  el.canvas.addEventListener('pointercancel', endDrag);

  /* ---------------------------- XUẤT ---------------------------- */
  function exportCanvas(p) { const c = mk(p.w, p.h); paintPage(c.getContext('2d'), p, false); return c; }
  const toBlob = c => new Promise(res => c.toBlob(res, 'image/png'));
  function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); }
  const base = n => n.replace(/\.[^.]+$/, '');
  el.png.onclick = async () => { const p = page(); S.sel = null; download(await toBlob(exportCanvas(p)), base(p.name) + '_vi.png'); };
  el.zip.onclick = async () => {
    if (!window.JSZip) { say('Thiếu JSZip.'); return; }
    const z = new JSZip(); let i = 0;
    for (const p of S.pages) { say(`Đang đóng gói ${++i}/${S.pages.length}…`); z.file(base(p.name) + '_vi.png', await toBlob(exportCanvas(p))); await new Promise(r => setTimeout(r, 0)); }
    download(await z.generateAsync({ type: 'blob' }), 'visionbox-typeset.zip'); say('Đã tải ZIP.');
  };

  if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw);
  window.addEventListener('resize', redraw);
  window.VXTypeset = { detect, layout, state: S };
})();
