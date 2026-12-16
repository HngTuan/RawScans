// GET /api/chapters?md=<mangadex-id> | ?al=<anilist-id>&title=...&native=...&raw=...&latest=...
// → danh sách chương 1 → mới nhất, mỗi chương kèm link đúng chương (ưu tiên NXB chính thức > VI > EN > các ngôn ngữ khác).
import { json, bad, cached } from '../../lib/util.js';
import { buildChapters } from '../../lib/rawnews.js';

export async function onRequestGet(ctx) {
  const u = new URL(ctx.request.url);
  const p = Object.fromEntries(u.searchParams);
  const md = /^[0-9a-f-]{36}$/.test(p.md || '') ? p.md : '';
  const q = {
    md,
    al: (p.al || '').replace(/\D/g, ''),
    mal: (p.mal || '').replace(/\D/g, ''),
    title: (p.title || '').slice(0, 140),
    native: (p.native || '').slice(0, 140),
    year: parseInt(p.year, 10) || null,
    raw: /^https?:\/\//i.test(p.raw || '') ? p.raw.slice(0, 260) : '',
    latest: (p.latest || '').slice(0, 24),
  };
  if (!q.md && !q.al && !q.mal && !q.title && !q.raw) return bad('Thiếu md / al / mal / title / raw');
  const ttl = Math.max(300, Math.min(7200, parseInt(ctx.env.CHAPTERS_TTL || '900', 10)));
  const rawSlug = q.raw ? '-' + q.raw.replace(/[^a-z0-9]/gi, '').slice(-32) : '';
  const key = 'chapters/v2/' + (q.md || `${q.al}-${q.mal}-${q.title}${rawSlug}`).toLowerCase().replace(/[^\w-]+/g, '_').slice(0, 140);
  try {
    if (p.fresh === '1') return json(await buildChapters(q));
    const { data, hit } = await cached(ctx, key, ttl, () => buildChapters(q));
    return json({ ...data, cached: hit }, { headers: { 'cache-control': `public, max-age=60, s-maxage=${ttl}, stale-while-revalidate=600` } });
  } catch (e) {
    return bad('Không lấy được danh sách chương: ' + (e.message || e), 502);
  }
}
