// GET /api/feed?limit=100&offset=0&lang=ja|ko|zh&fresh=1
// Truyện vừa cập nhật chương mới (MangaDex) — cache edge 2 phút, tự làm mới nên gần như realtime.
import { json, bad, cached } from '../../lib/util.js';
import { buildFeed } from '../../lib/rawnews.js';

export async function onRequestGet(ctx) {
  const u = new URL(ctx.request.url);
  const limit = Math.min(100, parseInt(u.searchParams.get('limit') || '100', 10) || 100);
  const offset = Math.min(9000, Math.max(0, parseInt(u.searchParams.get('offset') || '0', 10) || 0));
  const lang = ['ja', 'ko', 'zh'].includes(u.searchParams.get('lang')) ? u.searchParams.get('lang') : '';
  const fresh = u.searchParams.get('fresh') === '1';
  const ttl = Math.max(60, Math.min(900, parseInt(ctx.env.FEED_TTL || '120', 10)));
  const key = `feed/v1/${limit}/${offset}/${lang}`;
  try {
    let data, hit = false;
    if (fresh) {
      data = await buildFeed({ limit, offset, lang });
      try { ctx.waitUntil(caches.default.put(new Request('https://vb-cache.internal/' + key), new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` } }))); } catch (_) {}
    } else ({ data, hit } = await cached(ctx, key, ttl, () => buildFeed({ limit, offset, lang })));
    return json({ ...data, cached: hit }, { headers: { 'cache-control': `public, max-age=30, s-maxage=${ttl}, stale-while-revalidate=300` } });
  } catch (e) { return bad('Không lấy được feed: ' + (e.message || e), 502); }
}
