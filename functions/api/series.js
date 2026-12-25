// GET /api/series?id=<anilistId | mal:ID>
import { json, bad, cached } from '../../lib/util.js';
import { detailAniList, detailJikan } from '../../lib/anilist.js';

export async function onRequestGet(ctx) {
  const u = new URL(ctx.request.url);
  const id = (u.searchParams.get('id') || '').trim();
  if (!/^(\d{1,9}|mal:\d{1,9})$/.test(id)) return bad('id không hợp lệ');
  try {
    const { data: detail } = await cached(ctx, `series/v3/${id}`, 3600, () =>
      id.startsWith('mal:') ? detailJikan(id.slice(4)) : detailAniList(id));
    return json(detail, { headers: { 'cache-control': 'public, max-age=600' } });
  } catch (e) {
    return bad('Không lấy được chi tiết: ' + e.message, 502);
  }
}
