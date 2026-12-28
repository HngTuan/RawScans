/* =============================================================================
 * vx-clean-core.js — lõi của trang Xóa chữ (clean.html), không đụng tới giao diện
 *  - Tách mask thành vùng, tính khung cắt đúng tỉ lệ/kích thước model trả về
 *  - Gọi Gemini (Interactions API) vẽ lại riêng khung cắt
 *  - Căn lệch, khớp tông rồi chỉ lấy phần bị chữ che để ghép về đúng tọa độ
 * Ảnh dùng dạng ImageData {data,width,height}; mask là Uint8Array (0/1) cùng kích thước.
 * ========================================================================== */
(function () {
  'use strict';
  const API = 'https://generativelanguage.googleapis.com/v1beta/interactions';

  // Giá USD/ảnh theo bảng giá Google ngày 28/12/2026, chưa gồm token suy luận và ảnh gửi vào.
  const MODELS = [
    { id: 'gemini-nano-banana-3', label: 'Nano Banana 3 (khuyên dùng)', price: { '1K': .0336, '2K': .0504, '4K': .113 }, think: true },
    { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', price: { '1K': .0336, '2K': .0504, '4K': .113 }, think: true },
    { id: 'gemini-3-pro-image', label: 'Nano Banana Pro (đắt nhất)', price: { '1K': .134, '2K': .134, '4K': .24 }, think: false },
    { id: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite (chỉ 1K)', price: { '1K': .0336 }, think: true }
  ];
  const RATIOS = ['1:1', '4:5', '5:4', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9'].map(id => { const [a, b] = id.split(':'); return { id, r: a / b }; });
  const PAD = 48;        // khoảng tối thiểu từ chữ tới mép khung cắt
  const UNIT = 1024;     // khung 1024×1024 khớp đúng ảnh 1K → không phải phóng/thu, giữ nguyên hạt screentone

  const lum = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

  /* =============================== MASK =============================== */
  /** Nở mask r điểm ảnh theo hình vuông. */
  function dilate(m, w, h, r) {
    if (r <= 0) return m.slice();
    const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
    const pass = (src, dst, n, len, step, stride) => {
      for (let k = 0; k < n; k++) {
        const base = k * stride;
        let last = -1e9;
        for (let i = 0; i < len; i++) { const p = base + i * step; if (src[p]) last = i; if (i - last <= r) dst[p] = 1; }
        last = 1e9;
        for (let i = len - 1; i >= 0; i--) { const p = base + i * step; if (src[p]) last = i; if (last - i <= r) dst[p] = 1; }
      }
    };
    pass(m, t, h, w, 1, w); pass(t, o, w, h, w, 1);
    return o;
  }
  function erode(m, w, h, r) {
    const inv = m.map(v => v ? 0 : 1), d = dilate(inv, w, h, r);
    return d.map(v => v ? 0 : 1);
  }
  /** Làm mềm mép: trả Float32 0..1 (hai lượt trung bình trượt). */
  function feather(m, w, h, r) {
    let a = Float32Array.from(m), b = new Float32Array(w * h);
    if (r <= 0) return a;
    const pass = (src, dst, n, len, step, stride) => {
      const win = 2 * r + 1;
      for (let k = 0; k < n; k++) {
        const base = k * stride;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += src[base + clamp(i, 0, len - 1) * step];
        for (let i = 0; i < len; i++) {
          dst[base + i * step] = sum / win;
          sum += src[base + Math.min(len - 1, i + r + 1) * step] - src[base + Math.max(0, i - r) * step];
        }
      }
    };
    for (let k = 0; k < 2; k++) { pass(a, b, h, w, 1, w); pass(b, a, w, h, w, 1); }
    return a;
  }

  /** Các cụm rời nhau trong mask → [{x,y,w,h,mask}] (mask theo khung của cụm). */
  function components(m, w, h) {
    const C = 6, cw = Math.ceil(w / C), ch = Math.ceil(h / C), cell = new Int32Array(cw * ch);
    for (let y = 0; y < h; y++) for (let x = 0, p = y * w, cy = ((y / C) | 0) * cw; x < w; x++, p++) if (m[p]) cell[cy + ((x / C) | 0)] = -1;
    const boxes = [];
    for (let s = 0; s < cell.length; s++) {
      if (cell[s] !== -1) continue;
      const id = boxes.length + 1, st = [s];
      cell[s] = id; boxes.push({ x0: w, y0: h, x1: -1, y1: -1 });
      while (st.length) {
        const c = st.pop(), cx = c % cw, cy = (c / cw) | 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
          const nx = cx + i, ny = cy + j;
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
          const q = ny * cw + nx;
          if (cell[q] === -1) { cell[q] = id; st.push(q); }
        }
      }
    }
    const at = (x, y) => cell[((y / C) | 0) * cw + ((x / C) | 0)];
    for (let y = 0; y < h; y++) for (let x = 0, p = y * w; x < w; x++, p++) if (m[p]) {
      const b = boxes[at(x, y) - 1];
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
    }
    return boxes.map((b, k) => {
      const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, mask = new Uint8Array(bw * bh);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (m[(y + b.y0) * w + x + b.x0] && at(x + b.x0, y + b.y0) === k + 1) mask[y * bw + x] = 1;
      return { x: b.x0, y: b.y0, w: bw, h: bh, mask };
    });
  }

  const union = (a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };

  /** Gộp các cụm gần nhau vào một lượt gọi nếu cả nhóm vẫn nằm gọn trong một khung 1K. */
  function group(comps) {
    const gs = comps.map(c => ({ x: c.x, y: c.y, w: c.w, h: c.h, parts: [c] }));
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < gs.length && !again; i++) for (let j = i + 1; j < gs.length; j++) {
        const a = gs[i], b = gs[j], u = union(a, b);
        const gap = Math.max(a.x - b.x - b.w, b.x - a.x - a.w, a.y - b.y - b.h, b.y - a.y - a.h);
        if (gap > 160 || Math.max(u.w, u.h) > UNIT - 2 * PAD) continue;
        gs.splice(j, 1); gs[i] = Object.assign(u, { parts: a.parts.concat(b.parts) }); again = true; break;
      }
    }
    return gs;
  }

  /**
   * Khung cắt quanh box, đúng một tỉ lệ model hỗ trợ. Ưu tiên khung vuông 1024 px.
   * Khung chỉ được tràn ra ngoài trang khi trang quá hẹp; phần tràn sẽ là màu trắng.
   */
  function cropFor(box, W, H) {
    const nw = box.w + 2 * Math.min(PAD, W), nh = box.h + 2 * Math.min(PAD, H);
    let best = null;
    RATIOS.forEach((q, i) => {
      let h = Math.max(nh, nw / q.r, Math.min(UNIT / Math.max(1, q.r), H, W / q.r)), w = h * q.r;
      w = Math.round(w); h = Math.round(h);
      const over = Math.max(0, w - W) * h + Math.max(0, h - H) * w;
      const score = over * 8 + Math.max(w, h, UNIT) ** 2 * (i ? 1.25 : 1); // khung vuông ít bị lệch nhất
      if (!best || score < best.score) best = { w, h, ratio: q.id, score };
    });
    const place = (c, len, max) => len >= max ? Math.round((max - len) / 2) : clamp(Math.round(c - len / 2), 0, max - len);
    const long = Math.max(best.w, best.h);
    return {
      x: place(box.x + box.w / 2, best.w, W), y: place(box.y + box.h / 2, best.h, H), w: best.w, h: best.h,
      ratio: best.ratio, size: long <= 1400 ? '1K' : long <= 2800 ? '2K' : '4K'
    };
  }

  /** Đưa mask của nhóm về hệ tọa độ khung cắt. */
  function maskInCrop(g, c) {
    const m = new Uint8Array(c.w * c.h);
    g.parts.forEach(p => {
      for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
        const X = p.x + x - c.x, Y = p.y + y - c.y;
        if (p.mask[y * p.w + x] && X >= 0 && Y >= 0 && X < c.w && Y < c.h) m[Y * c.w + X] = 1;
      }
    });
    return m;
  }

  /* =============================== PHÂN TÍCH MÀU =============================== */
  /** Nền quanh cụm chữ là một màu phẳng? → [r,g,b] để tô thẳng, không cần AI. Ngược lại null. */
  function flatColor(img, c) {
    const R = 7, w = c.w + 2 * R, h = c.h + 2 * R, m = new Uint8Array(w * h);
    for (let y = 0; y < c.h; y++) m.set(c.mask.subarray(y * c.w, (y + 1) * c.w), (y + R) * w + R);
    const out = dilate(m, w, h, 6), inn = dilate(m, w, h, 1), ch = [[], [], []];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const X = x + c.x - R, Y = y + c.y - R, p = y * w + x;
      if (!out[p] || inn[p] || X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
      const i = (Y * img.width + X) * 4;
      for (let k = 0; k < 3; k++) ch[k].push(img.data[i + k]);
    }
    const n = ch[0].length;
    if (n < 30) return null;
    const med = ch.map(a => a.slice().sort((p, q) => p - q)[n >> 1]);
    let ok = 0;
    for (let i = 0; i < n; i++) if (ch.every((a, k) => Math.abs(a[i] - med[k]) <= 12)) ok++;
    return ok / n >= 0.985 ? med : null;
  }

  function isGray(img) {
    const d = img.data, step = 4 * Math.max(1, Math.floor(d.length / 4 / 40000));
    let bad = 0, n = 0;
    for (let i = 0; i < d.length; i += step, n++) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 14) bad++;
    return bad / n < 0.004;
  }

  /** Raw số sạch chỉ có vài mức xám: trả danh sách mức đó, ảnh nhiễu/JPEG trả null. */
  function toneLevels(img, skip) {
    const h = new Uint32Array(256), d = img.data;
    let n = 0;
    for (let p = 0; p < skip.length; p++) if (!skip[p]) { h[lum(d, p * 4)]++; n++; }
    const min = Math.max(10, n * 0.001), t = [];
    let covered = 0;
    for (let v = 0; v < 256; v++) if (h[v] >= min) { t.push(v); covered += h[v]; }
    return n && t.length >= 2 && t.length <= 16 && covered / n > 0.97 ? t : null;
  }

  /* =============================== GHÉP =============================== */
  /** Tìm độ lệch (dx,dy) của ảnh AI so với ảnh gốc, chỉ so phần không có chữ quanh vùng sửa. */
  function align(org, res, mask) {
    const w = org.width, h = org.height, M = 14, near = dilate(mask, w, h, 90), text = dilate(mask, w, h, 5), pts = [];
    const cnt = near.reduce((s, v, p) => s + (v && !text[p] ? 1 : 0), 0), step = Math.max(1, cnt / 7000);
    let next = 0, k = 0;
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
      if (!near[p] || text[p]) continue;
      if (k++ >= next) { next += step; if (x >= M && y >= M && x < w - M && y < h - M) pts.push(x, y); }
    }
    if (pts.length < 400) return { dx: 0, dy: 0, err: 0 };
    const A = org.data, B = res.data;
    const cost = (dx, dy) => { let s = 0; for (let i = 0; i < pts.length; i += 2) s += Math.abs(lum(A, (pts[i + 1] * w + pts[i]) * 4) - lum(B, ((pts[i + 1] + dy) * w + pts[i] + dx) * 4)); return s / (pts.length / 2); };
    const zero = cost(0, 0);
    let best = { dx: 0, dy: 0, err: zero };
    const tryAt = (dx, dy) => { if (Math.abs(dx) > M || Math.abs(dy) > M) return; const e = cost(dx, dy); if (e < best.err) best = { dx, dy, err: e }; };
    for (let dy = -12; dy <= 12; dy += 2) for (let dx = -12; dx <= 12; dx += 2) tryAt(dx, dy);
    const c = best;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) tryAt(c.dx + dx, c.dy + dy);
    return best.err < zero * 0.93 ? best : { dx: 0, dy: 0, err: zero };
  }

  /**
   * Ghép kết quả AI vào khung cắt gốc.
   * Trả { data: RGBA (alpha = mức ghép), warn, changed }. Điểm ngoài mask luôn có alpha 0.
   */
  function compose(org, res, mask, o) {
    const w = org.width, h = org.height, n = w * h, A = org.data, B = res.data;
    const al = align(org, res, mask), out = new ImageData(w, h), D = out.data;
    const at = (x, y) => (clamp(y + al.dy, 0, h - 1) * w + clamp(x + al.dx, 0, w - 1)) * 4;

    // Khớp độ sáng/tương phản theo phần tranh còn nguyên quanh chữ
    const near = dilate(mask, w, h, 60), text = dilate(mask, w, h, 5), fit = [0, 1, 2].map(() => ({ g: 1, b: 0 }));
    const s = [0, 1, 2].map(() => [0, 0, 0, 0]);
    let cnt = 0;
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) if (near[p] && !text[p]) {
      const i = p * 4, j = at(x, y); cnt++;
      for (let k = 0; k < 3; k++) { const a = A[i + k], b = B[j + k], q = s[k]; q[0] += a; q[1] += a * a; q[2] += b; q[3] += b * b; }
    }
    if (cnt > 500) s.forEach((q, k) => {
      const ma = q[0] / cnt, mb = q[2] / cnt, sa = Math.sqrt(Math.max(0, q[1] / cnt - ma * ma)), sb = Math.sqrt(Math.max(0, q[3] / cnt - mb * mb));
      const g = sa > 6 && sb > 6 ? clamp(sa / sb, 0.85, 1.18) : 1;
      fit[k] = { g, b: clamp(ma - mb * g, -28, 28) };
    });

    const tones = o.gray && o.clampTone ? toneLevels(org, text) : null;
    let snap = null;
    if (tones) { snap = new Uint8Array(256); for (let v = 0; v < 256; v++) snap[v] = tones.reduce((a, t) => Math.abs(t - v) < Math.abs(a - v) ? t : a, tones[0]); }

    const area = dilate(mask, w, h, 1), diff = new Uint8Array(n);
    let changed = 0, total = 0;
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) if (area[p]) {
      const i = p * 4, j = at(x, y);
      for (let k = 0; k < 3; k++) D[i + k] = clamp(B[j + k] * fit[k].g + fit[k].b, 0, 255);
      if (o.gray) { let v = lum(D, i); if (snap) v = snap[v]; D[i] = D[i + 1] = D[i + 2] = v; }
      total++;
      if (Math.max(Math.abs(D[i] - A[i]), Math.abs(D[i + 1] - A[i + 1]), Math.abs(D[i + 2] - A[i + 2])) > 36) { diff[p] = 1; changed++; }
    }
    // "Chỉ thay chỗ có chữ": giữ điểm gốc ở nơi AI trả về y hệt, kể cả khi nằm trong nét cọ
    let use = area;
    if (o.tight) { use = erode(dilate(diff, w, h, 7), w, h, 3); for (let p = 0; p < n; p++) use[p] &= area[p]; }
    const soft = feather(use, w, h, snap ? 0 : 1);
    for (let p = 0; p < n; p++) D[p * 4 + 3] = area[p] ? Math.round(clamp(soft[p] * 1.6, 0, 1) * 255) : 0;
    let warn = '';
    if (al.err > 42) warn = 'Ảnh AI lệch nhiều so với gốc, nên chạy lại';
    else if (total && changed / total < 0.01) warn = 'AI gần như không đổi gì, có thể chữ vẫn còn';
    return { data: out, warn, shift: [al.dx, al.dy], tones: tones ? tones.length : 0 };
  }

  /* =============================== PROMPT =============================== */
  /** Tọa độ [ymin,xmin,ymax,xmax] thang 0–1000, định dạng khung mà Gemini quen dùng. */
  const boxOf = (b, c) => [b.y - c.y, b.x - c.x, b.y + b.h - c.y, b.x + b.w - c.x].map((v, i) => clamp(Math.round(v / (i % 2 ? c.w : c.h) * 1000), 0, 1000));

  function buildPrompt(o) {
    const boxes = o.boxes.map(b => '[' + b.join(', ') + ']').join(', ');
    const note = o.note ? `\nExtra instruction from the artist for this page: ${o.note}` : '';
    if (o.style === 'short') {
      return `Edit IMAGE 1. Remove all the lettering inside these areas (format [ymin, xmin, ymax, xmax], scale 0-1000): ${boxes}, and redraw the area covered by the lettering. ` +
        `Do not change anything aside from redrawing the area covered by the lettering. Pay attention to speed lines and screentones. Return IMAGE 1 only, same framing and size.${note}`;
    }
    return `You are a professional manga cleaner and redraw artist. Edit IMAGE 1 and return only the edited IMAGE 1.

LETTERING TO REMOVE — areas of IMAGE 1, format [ymin, xmin, ymax, xmax], scale 0-1000: ${boxes}
Lettering means every character and sound effect there, including its outline, glow and drop shadow.

STEP 1, OBSERVE (think, do not output):
${o.hasPage ? '- Study IMAGE 2, the whole page. It is reference only. IMAGE 1 is the part of it at ' + `[${o.where.join(', ')}]` + '. Understand the scene, who and what is drawn, the perspective, and how the same character, clothing or background looks where nothing covers it.\n' : ''}- In IMAGE 1, look at what is visible between and around the strokes of the lettering. Follow each line that enters the covered area to where it comes out again.
- Work out what each covered area really is: hair, skin, fabric folds, speed lines, background, screentone, flat black or flat white.

STEP 2, REDRAW only what the lettering was covering:
- Join interrupted lines with the same thickness, taper, direction and ink density as the visible parts.
- Continue screentone and patterns seamlessly from the pixels touching the gap: same dot size, spacing, angle and gray value, evenly spread, no blur, no smooth gray instead of dots, no patch that looks lighter or darker.
- Keep gradients continuous; keep flat black solid and flat white clean.
- When something is uncertain, choose the simplest continuation of the surroundings. Do not invent objects, texture, speed lines, speech bubbles or new text.

KEEP EVERYTHING ELSE IDENTICAL:
- Same framing, scale and position of every line. Do not crop, zoom, shift, rotate, sharpen, denoise or recolor.
- Keep speech bubble and panel borders.${o.gray ? '\n- The page is black, white and gray only. Do not add any color tint.' : ''}${note}`;
  }

  /* =============================== GỌI GEMINI =============================== */
  let turn = 0;
  /**
   * images: [{label, data(base64), mime}]. Trả { data, mime }.
   * Không tự gọi lại khi quá giờ vì lượt đó có thể đã bị tính tiền.
   */
  async function request({ keys, model, prompt, images, ratio, size, think, signal }) {
    if (!keys.length) throw new Error('Chưa có API key, bấm 🔑 để thêm');
    const M = MODELS.find(m => m.id === model) || MODELS[0];
    const input = [];
    images.forEach(im => input.push({ type: 'text', text: im.label }, { type: 'image', mime_type: im.mime, data: im.data }));
    input.push({ type: 'text', text: prompt });
    const body = {
      model: M.id, input, store: false,
      response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: ratio, image_size: M.price[size] ? size : '1K' }
    };
    if (M.think) body.generation_config = { thinking_level: think };
    let k = turn++ % keys.length, left = keys.length, busy = 0, last;
    while (left > 0) {
      const ctrl = new AbortController(), stop = () => ctrl.abort();
      if (signal) { if (signal.aborted) throw new Error('Đã dừng'); signal.addEventListener('abort', stop, { once: true }); }
      const timer = setTimeout(stop, 300000);
      let res, raw;
      try {
        res = await fetch(API, { method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': keys[k] }, body: JSON.stringify(body) });
        raw = await res.text();
      } catch (e) {
        if (signal && signal.aborted) throw new Error('Đã dừng');
        throw new Error(ctrl.signal.aborted ? 'Gemini không trả lời sau 5 phút' : 'Lỗi mạng: ' + e.message);
      } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); }
      let j = null; try { j = JSON.parse(raw); } catch (_) {}
      const err = Array.isArray(j) ? j[0] && j[0].error : j && j.error, msg = (err && err.message) || raw.slice(0, 200);

      if (res.ok) {
        const out = (j && j.steps || []).filter(s => s.type === 'model_output').flatMap(s => s.content || []);
        const img = out.filter(c => c.type === 'image' && c.data).pop();
        if (img) return { data: img.data, mime: img.mime_type || 'image/png' };
        const why = out.filter(c => c.type === 'text').map(c => c.text).join(' ').trim() || ((j && j.errors || [])[0] || {}).message || (j && j.status) || 'không rõ lý do';
        throw new Error('Gemini không trả ảnh, có thể bị bộ lọc chặn: ' + why.slice(0, 160));
      }
      if (res.status === 400 && body.response_format.mime_type && /mime/i.test(msg)) { delete body.response_format.mime_type; continue; }
      if (res.status === 400 && body.generation_config && /thinking/i.test(msg)) { delete body.generation_config; continue; }
      if (res.status >= 500 && busy < 2) {
        await new Promise(r => setTimeout(r, 1500 * ++busy));
        continue;
      }
      const badKey = res.status === 401 || res.status === 403 || res.status === 429 || (res.status === 400 && /api[_ ]?key/i.test(msg));
      last = new Error(res.status === 429 ? 'Hết hạn mức (429). Model tạo ảnh cần key đã bật thanh toán' : `HTTP ${res.status}: ${msg.slice(0, 200)}`);
      if (!badKey) throw last;
      k = (k + 1) % keys.length; left--;
    }
    throw last;
  }

  (window.VX = window.VX || {}).clean = { MODELS, dilate, erode, components, group, cropFor, maskInCrop, flatColor, isGray, toneLevels, align, compose, boxOf, buildPrompt, request };
})();
