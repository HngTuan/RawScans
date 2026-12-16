// GET /api/refresh — làm nóng cache feed + tin tức (gọi bởi Cron Worker / GitHub Action mỗi 5 phút → cập nhật 24/24).
import { json } from '../../lib/util.js';
import { buildFeed, buildNews } from '../../lib/rawnews.js';

const put = (ctx, key, data, ttl) => {
  try { ctx.waitUntil(caches.default.put(new Request('https://vb-cache.internal/' + key), new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` } }))); } catch (_) {}
};
export async function onRequestGet(ctx) {
  const t0 = Date.now();
  const [feed, news] = await Promise.allSettled([buildFeed({ limit: 100, offset: 0 }), buildNews()]);
  if (feed.status === 'fulfilled') put(ctx, 'feed/v1/100/0/', feed.value, 120);
  if (news.status === 'fulfilled') put(ctx, 'news/v1', news.value, 600);
  return json({ ok: true, feed: feed.status === 'fulfilled' ? feed.value.items.length : feed.reason?.message, news: news.status === 'fulfilled' ? news.value.news.length : news.reason?.message, ms: Date.now() - t0 });
}
