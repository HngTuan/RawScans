// GET /api/news[?fresh=1] — tin tức manga + truyện sắp ra mắt (đã dịch sang tiếng Việt). Cache 10 phút.
import { json, bad, cached } from '../../lib/util.js';
import { buildNews } from '../../lib/rawnews.js';

export async function onRequestGet(ctx) {
  const fresh = new URL(ctx.request.url).searchParams.get('fresh') === '1';
  const ttl = Math.max(300, Math.min(3600, parseInt(ctx.env.NEWS_TTL || '600', 10)));
  const key = 'news/v1';
  try {
    let data, hit = false;
    if (fresh) {
      data = await buildNews();
      try { ctx.waitUntil(caches.default.put(new Request('https://vb-cache.internal/' + key), new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` } }))); } catch (_) {}
    } else ({ data, hit } = await cached(ctx, key, ttl, buildNews));
    return json({ ...data, cached: hit }, { headers: { 'cache-control': `public, max-age=60, s-maxage=${ttl}, stale-while-revalidate=600` } });
  } catch (e) { return bad('Không lấy được tin tức: ' + (e.message || e), 502); }
}
