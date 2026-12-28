/* =============================================================================
 * vx-lama.js — chế độ LaMa của trang Xóa chữ: chọn khung nhỏ nhất đủ dùng, điều khiển worker
 * Cần: vx-clean-core.js nạp trước.
 * ========================================================================== */
(function () {
  'use strict';
  const C = window.VX.clean;
  const SIDES = [256, 384, 512, 640, 768];  // thời gian tăng theo diện tích nên luôn chọn khung nhỏ nhất
  const IDLE = 120000;                      // nghỉ 2 phút thì tắt worker để trả ~800 MB RAM
  const RATE = 'vx_lama_rate_v1';
  let worker = null, workerGpu = false, idle = null;

  const stop = () => { clearTimeout(idle); if (worker) worker.terminate(); worker = null; };

  /** Khung cắt quanh box: cạnh bội số của 8, chừa nền quanh chữ ít nhất 48 px hoặc 1/4 cạnh dài. */
  function cropFor(box, W, H) {
    const long = Math.max(box.w, box.h), need = long + 2 * Math.max(48, Math.round(long / 4));
    const side = SIDES.find(s => s >= need) || Math.ceil(need / 8) * 8;
    const w = Math.min(side, Math.ceil(W / 8) * 8), h = Math.min(side, Math.ceil(H / 8) * 8);
    const place = (c, len, max) => len >= max ? 0 : Math.max(0, Math.min(max - len, Math.round(c - len / 2)));
    const k = Math.min(1, SIDES[SIDES.length - 1] / Math.max(w, h)), r8 = v => Math.max(64, Math.round(v * k / 8) * 8);
    return { x: place(box.x + box.w / 2, w, W), y: place(box.y + box.h / 2, h, H), w, h, mw: k < 1 ? r8(w) : w, mh: k < 1 ? r8(h) : h };
  }

  const area = c => c.mw * c.mh;
  /** Gộp hai cụm khi chạy chung một khung rẻ hơn chạy riêng. */
  function plan(comps, W, H) {
    const make = (b, parts) => ({ g: { x: b.x, y: b.y, w: b.w, h: b.h, parts }, crop: cropFor(b, W, H) });
    const gs = comps.map(c => make(c, [c]));
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < gs.length && !again; i++) for (let j = i + 1; j < gs.length; j++) {
        const a = gs[i], b = gs[j], x = Math.min(a.g.x, b.g.x), y = Math.min(a.g.y, b.g.y);
        const m = make({ x, y, w: Math.max(a.g.x + a.g.w, b.g.x + b.g.w) - x, h: Math.max(a.g.y + a.g.h, b.g.y + b.g.h) - y }, a.g.parts.concat(b.g.parts));
        if (m.crop.mw < m.crop.w || area(m.crop) > area(a.crop) + area(b.crop)) continue;
        gs.splice(j, 1); gs[i] = m; again = true; break;
      }
    }
    return gs;
  }

  /**
   * Bó mask về sát nét chữ. Nét chữ và viền của nó là mảng đặc dày hơn hạt tone/nét vẽ xung quanh:
   * tìm độ dày nhỏ nhất mà nền quanh vùng tô không có, mảng nào dày hơn mức đó trong vùng tô là chữ.
   * Không phân biệt được thì trả lại nguyên mask.
   */
  function tighten(img, mask) {
    const w = img.width, h = img.height, n = w * h, d = img.data, out = C.dilate(mask, w, h, 40), inn = C.dilate(mask, w, h, 3);
    const count = f => { let c = 0; for (let p = 0; p < n; p++) if (f(p)) c++; return c; };
    const total = count(p => mask[p]), ring = count(p => out[p] && !inn[p]);
    if (ring < 400) return mask;
    const pick = test => {
      const m = new Uint8Array(n);
      for (let p = 0; p < n; p++) m[p] = test((d[p * 4] * 77 + d[p * 4 + 1] * 150 + d[p * 4 + 2] * 29) >> 8) ? 1 : 0;
      for (let r = 1; r <= 6; r++) {
        const s = C.dilate(C.erode(m, w, h, r), w, h, r);
        if (count(p => s[p] && out[p] && !inn[p]) / ring < 0.004) return { s, r, size: count(p => s[p] && mask[p]) };
      }
      return { s: new Uint8Array(n), r: 0, size: 0 };
    };
    const dark = pick(v => v < 100), light = pick(v => v > 190);
    if (dark.size + light.size < total * 0.03) return mask;
    // Nới thêm để phủ góc nhọn bị phép lọc gọt mất và viền mỏng quanh chữ
    const a = C.dilate(dark.s, w, h, dark.r + 4), b = C.dilate(light.s, w, h, light.r + 4), fit = new Uint8Array(n);
    for (let p = 0; p < n; p++) fit[p] = a[p] | b[p];
    for (let p = 0; p < n; p++) fit[p] &= mask[p];
    return count(p => fit[p]) < total * 0.85 ? fit : mask;
  }

  /** Số giây ước tính theo tốc độ đo được ở lần chạy trước trên máy này; chưa đo thì trả 0. */
  function estimate(crops, gpu) {
    let r = 0; try { r = JSON.parse(localStorage.getItem(RATE) || '{}')[gpu ? 'gpu' : 'cpu'] || 0; } catch (_) {}
    return crops.reduce((s, c) => s + area(c), 0) * r / 1000;
  }
  function saveRate(gpu, ms, px) {
    try { const r = JSON.parse(localStorage.getItem(RATE) || '{}'); r[gpu ? 'gpu' : 'cpu'] = ms / px; localStorage.setItem(RATE, JSON.stringify(r)); } catch (_) {}
  }

  /** canvas: khung cắt gốc; mask: Uint8Array cùng cỡ khung. Trả Blob PNG đã vẽ lại. */
  async function run({ canvas, mask, crop, gpu, signal, onProgress }) {
    if (signal.aborted) throw new Error('Đã dừng');
    clearTimeout(idle);
    const { mw: w, mh: h } = crop, c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
    c.width = w; c.height = h;
    g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, 0, w, h);
    const big = C.dilate(mask, crop.w, crop.h, 2), m = new Uint8Array(w * h);
    if (w === crop.w && h === crop.h) m.set(big);
    else for (let y = 0; y < crop.h; y++) for (let x = 0; x < crop.w; x++) if (big[y * crop.w + x]) m[Math.min(h - 1, (y * h / crop.h) | 0) * w + Math.min(w - 1, (x * w / crop.w) | 0)] = 1;

    if (worker && workerGpu !== gpu) stop();
    if (!worker) { worker = new Worker('assets/vx-lama-worker.js'); workerGpu = gpu; }
    const me = worker;
    const out = await new Promise((resolve, reject) => {
      const end = (fn, v) => { signal.removeEventListener('abort', onAbort); me.onmessage = me.onerror = null; fn(v); };
      const onAbort = () => { stop(); end(reject, new Error('Đã dừng')); }; // không ngắt giữa chừng được nên phải tắt worker
      signal.addEventListener('abort', onAbort, { once: true });
      me.onerror = e => { stop(); end(reject, new Error('LaMa bị dừng đột ngột, có thể máy thiếu RAM' + (e.message ? ': ' + e.message : ''))); };
      me.onmessage = ({ data: d }) => {
        if (d.type === 'progress') onProgress(d.text, d.pct);
        else if (d.type === 'done') { saveRate(gpu, d.ms, w * h); end(resolve, d.out); }
        else { stop(); end(reject, new Error(d.message)); }
      };
      const image = g.getImageData(0, 0, w, h).data;
      me.postMessage({ image, mask: m, w, h, gpu }, [image.buffer, m.buffer]);
    });
    idle = setTimeout(stop, IDLE);
    g.putImageData(new ImageData(out, w, h), 0, 0);
    return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Không tạo được ảnh kết quả')), 'image/png'));
  }

  window.VX.lama = { plan, cropFor, tighten, estimate, run, stop };
})();
