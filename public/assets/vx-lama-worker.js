/* =============================================================================
 * vx-lama-worker.js — chạy model LaMa manga trong Web Worker để trang không bị đơ.
 * Model: ogkalu/lama-manga-onnx-dynamic (Apache-2.0), chuyển từ dreMaz/AnimeMangaInpainting.
 * Thư viện: onnxruntime-web (MIT). Cả hai ghim đúng phiên bản và kiểm tra mã băm.
 * ========================================================================== */
'use strict';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const LIB = {
  cpu: ['ort.wasm.min.js', 'sha256-uKeMQIxA2mX9yLoIRveylI6SpMbWsjzI5BZeQorZVEM='],
  gpu: ['ort.webgpu.min.js', 'sha256-A/RCO9Ev2/XrT/z2waPEccdg4QwqFTPxymT1p2GcdzE=']
};
const MODEL = {
  url: 'https://huggingface.co/ogkalu/lama-manga-onnx-dynamic/resolve/ee4ed4a8447b6730fc41d34f90876b6c48af925a/lama-manga-dynamic.onnx',
  size: 206291843,
  sha256: 'de31ffa5ba26916b8ea35319f6c12151ff9654d4261bccf0583a69bb095315f9'
};
const CACHE = 'vx-models-v1';
let session = null;

const say = (text, pct) => postMessage({ type: 'progress', text, pct });

async function loadModel() {
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = cache && await cache.match(MODEL.url);
  if (hit) { say('Đang mở model LaMa đã lưu…'); return new Uint8Array(await hit.arrayBuffer()); }

  let res;
  try { res = await fetch(MODEL.url); } catch (_) { throw new Error('Không tải được model LaMa, kiểm tra mạng rồi thử lại'); }
  if (!res.ok) throw new Error('Không tải được model LaMa (HTTP ' + res.status + ')');
  const buf = new Uint8Array(MODEL.size), rd = res.body.getReader();
  let got = 0, shown = -1;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    if (got + value.length > buf.length) throw new Error('File model LaMa sai kích thước');
    buf.set(value, got); got += value.length;
    const pct = Math.floor(got / buf.length * 100);
    if (pct !== shown) { shown = pct; say(`Tải model LaMa lần đầu: ${pct}% của ${Math.round(MODEL.size / 1e6)} MB`, pct); }
  }
  say('Đang kiểm tra file model…');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
  if (got !== buf.length || hash !== MODEL.sha256) throw new Error('File model LaMa tải về bị lỗi, hãy thử lại');
  if (cache) await cache.put(MODEL.url, new Response(buf)).catch(() => say('Trình duyệt không đủ chỗ lưu model, lần sau phải tải lại'));
  return buf;
}

async function init(gpu) {
  const [file, integrity] = gpu ? LIB.gpu : LIB.cpu;
  say('Đang nạp thư viện chạy model…');
  let lib;
  try { lib = await (await fetch(ORT + file, { integrity })).blob(); } catch (_) { throw new Error('Không tải được thư viện chạy model, kiểm tra mạng rồi thử lại'); }
  const u = URL.createObjectURL(new Blob([lib], { type: 'text/javascript' }));
  importScripts(u); URL.revokeObjectURL(u);
  ort.env.wasm.wasmPaths = ORT;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const model = await loadModel();
  say('Đang khởi động LaMa, máy yếu có thể mất nửa phút…');
  session = await ort.InferenceSession.create(model, { executionProviders: [gpu ? 'webgpu' : 'wasm'] });
}

async function run({ image, mask, w, h }) {
  const n = w * h, img = new Float32Array(n * 3), msk = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    if (mask[p]) { msk[p] = 1; continue; } // vùng cần vẽ để trống, model không nhìn thấy chữ cũ
    img[p] = image[p * 4] / 255; img[n + p] = image[p * 4 + 1] / 255; img[2 * n + p] = image[p * 4 + 2] / 255;
  }
  const t0 = performance.now();
  const res = await session.run({ image: new ort.Tensor('float32', img, [1, 3, h, w]), mask: new ort.Tensor('float32', msk, [1, 1, h, w]) });
  const o = res[session.outputNames[0]], d = await o.getData(), out = new Uint8ClampedArray(n * 4);
  for (let p = 0; p < n; p++) {
    if (!(d[p] === d[p])) throw new Error('LaMa trả kết quả hỏng' + ' (NaN)');
    out[p * 4] = d[p] * 255; out[p * 4 + 1] = d[n + p] * 255; out[p * 4 + 2] = d[2 * n + p] * 255; out[p * 4 + 3] = 255;
  }
  o.dispose();
  return { out, ms: performance.now() - t0 };
}

onmessage = async ({ data }) => {
  try {
    if (!session) await init(data.gpu);
    say('Đang vẽ lại…');
    const { out, ms } = await run(data);
    postMessage({ type: 'done', out, ms }, [out.buffer]);
  } catch (e) { postMessage({ type: 'error', message: String(e && e.message || e).slice(0, 300) }); }
};
