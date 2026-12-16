// RawNews core: feed đa nguồn 24/24, danh sách chương 1 → mới nhất kèm link chính xác từng chương,
// tin tức & truyện mới sắp ra mắt (tự dịch tiếng Việt). Chỉ lấy metadata, không lưu/phát ảnh truyện.
import { getJSON, pool, stripHtml, norm, UA } from './util.js';
import { jpToVi, hasJapanese, viChapterLabel } from './jp.js';
import { mdFind } from './latest.js';
import { isOfficial } from './anilist.js';
import REGISTRY from './registry.json';

const MD = 'https://api.mangadex.org';
const AL = 'https://graphql.anilist.co';
const RATING = 'contentRating[]=safe&contentRating[]=suggestive';
const RATING_ALL = RATING + '&contentRating[]=erotica';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ============================== REGISTRY HELPERS ============================== */
const SITES = (REGISTRY.sites || []).map(([engine, name, domain]) => ({
  engine,
  name,
  domain: String(domain || '').toLowerCase().replace(/\/$/, ''),
}));

export function matchSite(url = '') {
  const lower = String(url || '').toLowerCase();
  if (!lower) return null;
  for (const s of SITES) {
    if (s.domain && lower.includes(s.domain)) return s;
  }
  return null;
}

function isDirectChapterOrSeries(url = '') {
  if (!url) return false;
  if (/twitter\.com|x\.com|wikipedia\.org|fandom\.com|anilist\.co|myanimelist\.net|youtube\.com/i.test(url)) return false;
  return /episode|chapter|viewer|comic|series|title|webtoon|viewer|manga|book|detail|content/i.test(url) || !!matchSite(url);
}

function pickBestOfficialLink(links = []) {
  let best = null, bestScore = -999;
  for (const lk of links) {
    if (!lk || !lk.url || !/^https?:\/\//.test(lk.url)) continue;
    const site = matchSite(lk.url);
    const off = isOfficial(lk.url);
    let score = 0;
    if (site) score += 120;
    if (off) score += 80;
    if (isDirectChapterOrSeries(lk.url)) score += 40;
    if (['Japanese', 'Korean', 'Chinese'].includes(lk.language)) score += 20;
    if (/twitter\.com|x\.com|wikipedia|fandom|anilist|myanimelist/i.test(lk.url)) score -= 200;
    if (score > bestScore) { bestScore = score; best = { url: lk.url, site: site ? site.name : (lk.site || ''), matched: site, official: off || !!site, score }; }
  }
  return best && best.score > 0 ? best : null;
}

const pickTitle = (a) => a.title?.en || a.title?.['ja-ro'] || Object.values(a.title || {})[0] || 'Không tên';
const nativeOf = (a) => {
  const alts = (a.altTitles || []).flatMap(o => Object.entries(o));
  for (const p of ['ja', 'ko', 'zh', 'zh-hk']) {
    const f = alts.find(([k]) => k === p);
    if (f) return f[1];
  }
  const t = a.title || {};
  return t.ja || t.ko || t.zh || '';
};
const viTitle = (a) => (a.altTitles || []).map(o => o.vi).find(Boolean) || '';
const typeOf = (lang) => ({ ja: 'Manga', ko: 'Manhwa', zh: 'Manhua', 'zh-hk': 'Manhua', JP: 'Manga', KR: 'Manhwa', CN: 'Manhua', TW: 'Manhua' }[lang] || 'Manga');
const statusVi = (s) => ({
  ongoing: 'Còn tiếp', RELEASING: 'Còn tiếp',
  completed: 'Hoàn thành', FINISHED: 'Hoàn thành',
  hiatus: 'Tạm ngưng', HIATUS: 'Tạm ngưng',
  cancelled: 'Đã hủy', CANCELLED: 'Đã hủy',
  NOT_YET_RELEASED: 'Sắp ra',
}[s] || 'Còn tiếp');

function coverUrl(id, rels) {
  const c = (rels || []).find(r => r.type === 'cover_art')?.attributes?.fileName;
  return c ? `https://uploads.mangadex.org/covers/${id}/${c}.512.jpg` : '';
}

export function officialLinksOf(links = {}) {
  const out = [];
  const add = (site, url) => { if (url && /^https?:\/\//.test(url) && (isOfficial(url) || matchSite(url))) out.push({ site, url }); };
  add('Trang gốc (RAW)', links.raw);
  add('Bản tiếng Anh chính thức', links.engtl);
  add('BookWalker', links.bw ? (links.bw.startsWith('http') ? links.bw : `https://bookwalker.jp/${links.bw}`) : '');
  add('Amazon', links.amz);
  add('CDJapan', links.cdj);
  add('eBookJapan', links.ebj);
  return out;
}
const mdPage = (id) => `https://mangadex.org/title/${id}`;

function xmlTag(block, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  if (!m) return '';
  return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}
function xmlAttr(block, tag, attr) {
  const m = new RegExp(`<${tag}[^>]*\\b${attr}=["']([^"']+)["']`, 'i').exec(block);
  return m ? m[1].trim() : '';
}
function parseGigaTitle(raw) {
  const cleaned = stripHtml(raw || '').trim();
  // Dạng phổ biến: "[第232話]チェンソーマン" hoặc "第15話 作品名"
  let m = /^[【\[]\s*([^】\]]+?)\s*[】\]]\s*(.+)$/.exec(cleaned);
  let chapRaw = '', series = cleaned;
  if (m) { chapRaw = m[1]; series = m[2]; }
  else {
    m = /^(.+?)\s+[【\[]\s*([^】\]]+?)\s*[】\]]$/.exec(cleaned);
    if (m) { series = m[1]; chapRaw = m[2]; }
  }
  const numM = (chapRaw || series).match(/(\d+(?:\.\d+)?)/);
  const chNum = numM ? numM[1] : '';
  return { series: series.trim() || cleaned, chNum, chapRaw: chapRaw || chNum };
}

/* ============================== 1. FEED 24/24 (GIGAVIEWER + MANGADEX + ANILIST) ============================== */
const GIGA_FEEDS = [
  { name: 'Shonen Jump+', host: 'shonenjumpplus.com', rss: 'https://shonenjumpplus.com/rss' },
  { name: 'Tonari no Young Jump', host: 'tonarinoyj.jp', rss: 'https://tonarinoyj.jp/rss' },
  { name: 'Sunday Webry', host: 'www.sunday-webry.com', rss: 'https://www.sunday-webry.com/rss' },
  { name: 'Comic Days', host: 'comic-days.com', rss: 'https://comic-days.com/rss' },
  { name: 'Kurage Bunch', host: 'kuragebunch.com', rss: 'https://kuragebunch.com/rss' },
  { name: 'MAGCOMI', host: 'magcomi.com', rss: 'https://magcomi.com/rss' },
  { name: 'Comic Gardo', host: 'comic-gardo.com', rss: 'https://comic-gardo.com/rss' },
  { name: 'Comic Zenon', host: 'comic-zenon.com', rss: 'https://comic-zenon.com/rss' },
  { name: 'Web Action', host: 'comic-action.com', rss: 'https://comic-action.com/rss' },
  { name: 'Comic Trail', host: 'comic-trail.com', rss: 'https://comic-trail.com/rss' },
];

async function fetchGigaRssBatch() {
  const out = [];
  const resList = await pool(GIGA_FEEDS, 10, async (site) => {
    const res = await fetch(site.rss, { headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(6500) });
    if (!res.ok) return [];
    const xml = await res.text();
    const blocks = xml.split(/<item[ >]/i).slice(1, 14);
    return blocks.map((b) => {
      const rawTitle = xmlTag(b, 'title');
      const link = stripHtml(xmlTag(b, 'link'));
      const pubDate = xmlTag(b, 'pubDate');
      const thumb = xmlAttr(b, 'enclosure', 'url') || xmlAttr(b, 'media:thumbnail', 'url') || xmlAttr(b, 'giga:thumbnail', 'url');
      const { series, chNum, chapRaw } = parseGigaTitle(rawTitle);
      const updatedAt = pubDate && !isNaN(Date.parse(pubDate)) ? new Date(pubDate).toISOString() : new Date().toISOString();
      return {
        id: `giga-${site.host}-${norm(series).slice(0, 32) || Math.random().toString(36).slice(2, 8)}`,
        title: series,
        titleVi: '',
        native: series,
        desc: `Phát hành trực tiếp trên ${site.name}.`,
        cover: thumb,
        type: 'Manga',
        status: 'Còn tiếp',
        genres: ['Manga'],
        chapter: chNum,
        chapterLabel: viChapterLabel(chapRaw, chNum),
        chapterTitle: '',
        updatedAt,
        url: link || `https://${site.host}/`,
        rawUrl: link || '',
        official: true,
        platform: site.name,
        links: [{ site: site.name, url: link || `https://${site.host}/` }],
        popularity: 65000,
        trending: 82,
        al: null, mal: null, mu: null,
        lang: 'ja',
      };
    }).filter(x => x.title && x.url);
  });
  for (const arr of resList) if (Array.isArray(arr)) out.push(...arr);
  return out;
}

async function fetchMangaDexFeed({ limit = 100, offset = 0, lang = '' }) {
  const langQ = lang ? `&originalLanguage[]=${encodeURIComponent(lang)}` : '';
  const m = await getJSON(`${MD}/manga?limit=${limit}&offset=${offset}&order[latestUploadedChapter]=desc&includes[]=cover_art&${RATING}&hasAvailableChapters=true${langQ}`, {}, 10000);
  const mangas = m.data || [];
  const chIds = mangas.map(x => x.attributes.latestUploadedChapter).filter(Boolean);
  let chMap = new Map();
  if (chIds.length) {
    const q = chIds.map(i => `ids[]=${i}`).join('&');
    const c = await getJSON(`${MD}/chapter?${q}&limit=100&${RATING_ALL}&includeExternalUrl=1`, {}, 9000).catch(() => ({ data: [] }));
    chMap = new Map((c.data || []).map(x => [x.id, x.attributes]));
  }
  const items = mangas.map((x) => {
    const a = x.attributes;
    const ch = chMap.get(a.latestUploadedChapter) || {};
    const links = a.links || {};
    const off = officialLinksOf(links);
    const chNum = ch.chapter || a.lastChapter || '';
    const readable = ch.readableAt || ch.publishAt || a.updatedAt;
    const tags = (a.tags || []).map(t => t.attributes?.name?.en).filter(Boolean).slice(0, 4);
    const primaryUrl = ch.externalUrl || off[0]?.url || (a.latestUploadedChapter ? `https://mangadex.org/chapter/${a.latestUploadedChapter}` : mdPage(x.id));
    const matched = matchSite(primaryUrl) || (links.raw && matchSite(links.raw));
    return {
      id: x.id,
      mdId: x.id,
      title: pickTitle(a),
      titleVi: viTitle(a),
      native: nativeOf(a),
      desc: stripHtml(a.description?.vi || a.description?.en || '').slice(0, 420),
      cover: coverUrl(x.id, x.relationships),
      type: typeOf(a.originalLanguage),
      status: statusVi(a.status),
      genres: tags,
      chapter: chNum ? String(chNum) : '',
      chapterLabel: viChapterLabel(chNum ? `Chương ${chNum}` : '', chNum),
      chapterTitle: ch.title ? (hasJapanese(ch.title) ? jpToVi(ch.title) : ch.title) : '',
      updatedAt: readable || null,
      url: ch.externalUrl || (a.latestUploadedChapter ? `https://mangadex.org/chapter/${a.latestUploadedChapter}` : mdPage(x.id)),
      rawUrl: links.raw || ch.externalUrl || '',
      official: !!ch.externalUrl || off.length > 0,
      platform: matched ? matched.name : (off[0]?.site || 'MangaDex Official'),
      links: off,
      popularity: a.year ? 42000 : 30000,
      trending: 65,
      al: links.al || null, mal: links.mal || null, mu: links.mu || null,
      lang: a.originalLanguage,
    };
  });
  return { items, total: m.total || items.length };
}

const AL_SLICE_FIELDS = `id idMal siteUrl title{romaji english native} description(asHtml:false) countryOfOrigin status chapters volumes popularity trending updatedAt genres startDate{year} coverImage{large} externalLinks{url site language type}`;

async function fetchAniListBatch({ page = 1, lang = '' } = {}) {
  const cMap = { ja: 'JP', ko: 'KR', zh: 'CN' };
  const country = cMap[lang] || null;
  let query, vars = { page };
  if (country) {
    query = `query($page:Int,$c:CountryCode){ p1:Page(page:$page,perPage:50){media(type:MANGA,countryOfOrigin:$c,status:RELEASING,sort:[UPDATED_AT_DESC],isAdult:false){${AL_SLICE_FIELDS}}} }`;
    vars.c = country;
  } else {
    query = `query($page:Int){
      jp:Page(page:$page,perPage:40){media(type:MANGA,countryOfOrigin:JP,status:RELEASING,sort:[UPDATED_AT_DESC],isAdult:false){${AL_SLICE_FIELDS}}}
      kr:Page(page:$page,perPage:30){media(type:MANGA,countryOfOrigin:KR,status:RELEASING,sort:[UPDATED_AT_DESC],isAdult:false){${AL_SLICE_FIELDS}}}
      cn:Page(page:$page,perPage:20){media(type:MANGA,countryOfOrigin:CN,status:RELEASING,sort:[UPDATED_AT_DESC],isAdult:false){${AL_SLICE_FIELDS}}}
    }`;
  }
  const d = await getJSON(AL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: vars }) }, 9000);
  const rawList = country ? (d.data?.p1?.media || []) : [...(d.data?.jp?.media || []), ...(d.data?.kr?.media || []), ...(d.data?.cn?.media || [])];
  return rawList.map((m) => {
    const best = pickBestOfficialLink(m.externalLinks || []);
    const chap = m.chapters ? String(m.chapters) : '';
    const title = m.title?.english || m.title?.romaji || m.title?.native || 'Không tên';
    const rawLinks = (m.externalLinks || []).filter(l => l.url && isOfficial(l.url)).slice(0, 6).map(l => ({ site: l.site, url: l.url }));
    return {
      id: 'al-' + m.id,
      al: String(m.id),
      mal: m.idMal ? String(m.idMal) : null,
      title,
      titleVi: '',
      native: m.title?.native || m.title?.romaji || '',
      desc: stripHtml(m.description || '').slice(0, 420),
      cover: m.coverImage?.large || '',
      type: typeOf(m.countryOfOrigin),
      status: statusVi(m.status),
      genres: (m.genres || []).slice(0, 4),
      chapter: chap,
      chapterLabel: chap ? `Chương ${chap}` : statusVi(m.status),
      chapterTitle: '',
      updatedAt: m.updatedAt ? new Date(m.updatedAt * 1000).toISOString() : new Date().toISOString(),
      url: best?.url || m.siteUrl || 'https://anilist.co',
      rawUrl: best?.url || '',
      official: !!best?.official,
      platform: best?.site || 'AniList',
      links: rawLinks,
      popularity: m.popularity || 5000,
      trending: m.trending || 20,
      year: m.startDate?.year || null,
      lang: { JP: 'ja', KR: 'ko', CN: 'zh', TW: 'zh' }[m.countryOfOrigin] || 'ja',
    };
  });
}

function seedItemsMapped() {
  return (REGISTRY.seed || []).map((s) => ({
    id: s.seriesId,
    title: s.title,
    titleVi: '',
    native: s.nativeTitle || '',
    desc: s.description || '',
    cover: s.coverUrl || '',
    type: s.type || 'Manga',
    status: s.status || 'Còn tiếp',
    genres: s.genres || [],
    chapter: s.chapterNum || '',
    chapterLabel: viChapterLabel(s.rawChapter, s.chapterNum),
    chapterTitle: '',
    // Đặt mốc cơ sở trước khi hợp nhất với dữ liệu live (AniList/MangaDex/RSS sẽ ghi đè bằng thời gian & chương mới nhất thật)
    updatedAt: new Date(Date.now() - Math.max(180, (Number(s.minutesAgo) || 30) * 12) * 60000).toISOString(),
    url: s.url,
    rawUrl: s.url,
    official: true,
    platform: s.platform || 'Chính thức',
    links: s.url ? [{ site: s.platform || 'Trang gốc', url: s.url }] : [],
    popularity: s.popularity || 100000,
    trending: s.trending || 90,
    al: null, mal: null, mu: null,
    lang: s.type === 'Manhwa' ? 'ko' : s.type === 'Manhua' ? 'zh' : 'ja',
  }));
}

/** Gộp danh sách truyện mới nhất từ GigaViewer RSS + MangaDex + AniList + Seed đã xác minh. */
export async function buildFeed({ limit = 100, offset = 0, lang = '' } = {}) {
  limit = Math.min(100, Math.max(10, limit));
  const alPage = Math.floor(offset / 50) + 1;
  const wantGiga = offset === 0 && (!lang || lang === 'ja');

  const [mdRes, alRes, gigaRes] = await Promise.allSettled([
    fetchMangaDexFeed({ limit, offset, lang }),
    fetchAniListBatch({ page: alPage, lang }),
    wantGiga ? fetchGigaRssBatch() : Promise.resolve([]),
  ]);

  const mdData = mdRes.status === 'fulfilled' ? mdRes.value : { items: [], total: 0 };
  const alItems = alRes.status === 'fulfilled' ? alRes.value : [];
  const gigaItems = gigaRes.status === 'fulfilled' ? gigaRes.value : [];

  const byKey = new Map();

  function mergeInto(item, priority) {
    const keys = [norm(item.title), norm(item.native)].filter(Boolean);
    let existing = null;
    for (const k of keys) { if (byKey.has(k)) { existing = byKey.get(k); break; } }
    if (!existing) {
      for (const k of keys) byKey.set(k, item);
      if (!keys.length) byKey.set(String(item.id), item);
      return;
    }
    // Bổ sung metadata giàu hơn giữa các nguồn (ảnh bìa, mô tả, ID, link chính thức)
    if (!existing.cover && item.cover) existing.cover = item.cover;
    if (!existing.desc && item.desc) existing.desc = item.desc;
    if (!existing.mdId && item.mdId) existing.mdId = item.mdId;
    if (!existing.al && item.al) existing.al = item.al;
    if (!existing.mal && item.mal) existing.mal = item.mal;
    if (!existing.mu && item.mu) existing.mu = item.mu;
    if (!existing.rawUrl && item.rawUrl) existing.rawUrl = item.rawUrl;
    if ((item.popularity || 0) > (existing.popularity || 0)) existing.popularity = item.popularity;
    if ((item.trending || 0) > (existing.trending || 0)) existing.trending = item.trending;
    if (Array.isArray(item.links) && item.links.length) {
      const seen = new Set((existing.links || []).map(l => l.url));
      existing.links = [...(existing.links || []), ...item.links.filter(l => !seen.has(l.url))].slice(0, 6);
    }
    const existingNum = parseFloat(existing.chapter) || 0;
    const newNum = parseFloat(item.chapter) || 0;
    if (item.updatedAt && (!existing.updatedAt || new Date(item.updatedAt) > new Date(existing.updatedAt))) {
      existing.updatedAt = item.updatedAt;
    }
    if (newNum > existingNum || (priority > 0 && item.official && !existing.official)) {
      if (newNum >= existingNum && item.chapter) { existing.chapter = item.chapter; existing.chapterLabel = item.chapterLabel; }
      if (item.url && (item.official || !existing.official)) { existing.url = item.url; existing.official = item.official; existing.platform = item.platform; }
    }
  }

  // Thứ tự gộp: AniList (bìa đẹp + popularity + link NXB) → MangaDex (chương realtime) → Seed (bộ nổi bật + mô tả tiếng Việt + link chính hãng) → GigaViewer RSS (raw mới từng giờ)
  for (const x of alItems) mergeInto(x, 0);
  for (const x of mdData.items) mergeInto(x, 1);
  if (offset === 0 && !lang) for (const x of seedItemsMapped()) mergeInto(x, 1);
  for (const x of gigaItems) mergeInto(x, 2);

  // Deduplicate Values (1 object có thể gắn dưới cả title và native)
  const unique = Array.from(new Set(byKey.values())).map((it) => ({
    ...it,
    chapterLabel: viChapterLabel(it.chapterLabel, it.chapter),
  }));
  unique.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));

  return {
    items: unique,
    total: Math.max(unique.length, mdData.total || unique.length),
    offset,
    sources: { md: mdData.items.length, al: alItems.length, giga: gigaItems.length },
    at: new Date().toISOString(),
  };
}

/* ============================== 2. CHAPTERS 1 → MỚI NHẤT ============================== */
const LANG_PREF = { vi: 0, en: 1, ja: 2, ko: 2, zh: 2 };
const CH_LANGS = ['vi', 'en'];
const GIGA_HOSTS = [
  'shonenjumpplus.com', 'tonarinoyj.jp', 'www.sunday-webry.com', 'sunday-webry.com', 'comic-days.com',
  'kuragebunch.com', 'magcomi.com', 'comic-gardo.com', 'comic-zenon.com', 'comic-action.com',
  'comic-trail.com', 'comicborder.com', 'comic-ogyaaa.com', 'feelweb.jp', 'heros-web.com', 'comic-earthstar.com',
];

async function extractGigaViewerChapters(urls) {
  const candidates = urls.filter((u) => {
    try { return GIGA_HOSTS.some(h => new URL(u).hostname.includes(h.replace(/^www\./, ''))); } catch { return false; }
  });
  for (const u of candidates.slice(0, 2)) {
    try {
      const parsed = new URL(u);
      const host = parsed.hostname;
      let seriesId = (/\/series\/(\d+)/.exec(parsed.pathname) || [])[1] || '';
      if (!seriesId && /\/episode\/\d+/.test(parsed.pathname)) {
        const res = await fetch(u, { headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(5500) });
        if (res.ok) {
          const html = await res.text();
          const m = html.match(/id=['"]episode-json['"][^>]*data-value=['"]([^'"]+)['"]/);
          if (m) {
            const j = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'"));
            seriesId = String(j?.readableProduct?.series?.id || '');
          }
        }
      }
      if (!seriesId) continue;
      const atomRes = await fetch(`https://${host}/atom/series/${seriesId}`, { headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(6500) });
      if (!atomRes.ok) continue;
      const xml = await atomRes.text();
      const entries = xml.split(/<entry[ >]/i).slice(1);
      if (entries.length <= 1) continue; // một số truyện miễn phí chỉ trả 1 entry gần nhất
      const matched = matchSite(u);
      const list = [];
      for (const e of entries) {
        const rawTitle = stripHtml(xmlTag(e, 'title'));
        const href = xmlAttr(e, 'link', 'href') || stripHtml(xmlTag(e, 'id'));
        if (!href || !/^https?:\/\//.test(href)) continue;
        const pub = xmlTag(e, 'published') || xmlTag(e, 'updated') || null;
        const { chNum, chapRaw } = parseGigaTitle(rawTitle);
        if (!chNum) continue;
        list.push({
          n: chNum, v: parseFloat(chNum),
          title: jpToVi(rawTitle), lang: 'raw', at: pub,
          url: href, official: true, source: matched?.name || host,
        });
      }
      if (list.length) return list;
    } catch (_) {}
  }
  return [];
}

function buildOfficialPatternUrl(urls, chapNum) {
  for (const u of urls) {
    if (!u) continue;
    // Naver Webtoon: https://comic.naver.com/webtoon/list?titleId=12345 → detail?titleId=12345&no=<N>
    const nav = /comic\.naver\.com\/webtoon\/(?:list|detail)[^#]*titleId=(\d+)/i.exec(u);
    if (nav) return { url: `https://comic.naver.com/webtoon/detail?titleId=${nav[1]}&no=${chapNum}`, source: 'Naver Webtoon' };
    // WEBTOON Global: https://www.webtoons.com/en/action/solo-leveling/list?title_no=12345
    const wt = /webtoons\.com\/([a-z-]+)\/([^/]+)\/([^/]+)\/[^?]*\?title_no=(\d+)/i.exec(u);
    if (wt) return { url: `https://www.webtoons.com/${wt[1]}/${wt[2]}/${wt[3]}/episode-${chapNum}/viewer?title_no=${wt[4]}&episode_no=${chapNum}`, source: 'WEBTOON' };
  }
  return null;
}

async function fetchAniListLinksFor({ al, title }) {
  if (!al && !title) return null;
  const query = al
    ? `query($id:Int){Media(id:$id,type:MANGA){chapters siteUrl externalLinks{site url language type}}}`
    : `query($s:String){Media(search:$s,type:MANGA){chapters siteUrl externalLinks{site url language type}}}`;
  try {
    const d = await getJSON(AL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: al ? { id: Number(al) } : { s: title } }) }, 5500);
    return d.data?.Media || null;
  } catch { return null; }
}

export async function buildChapters({ md, al, mal, title, native, year, raw, latest } = {}) {
  const [mdRes, alMediaRes] = await Promise.allSettled([
    (md && /^[0-9a-f-]{36}$/.test(md))
      ? getJSON(`${MD}/manga/${md}?includes[]=cover_art`, {}, 8000).then(r => r.data)
      : (title || al || mal || native)
        ? mdFind({ id: al || '', idMal: mal || null, titles: [title, native].filter(Boolean), year: year || null, mdId: null })
        : Promise.resolve(null),
    (!raw && (al || title)) ? fetchAniListLinksFor({ al, title }) : Promise.resolve(null),
  ]);

  const manga = mdRes.status === 'fulfilled' ? mdRes.value : null;
  const alMedia = alMediaRes.status === 'fulfilled' ? alMediaRes.value : null;
  const id = manga?.id || '';
  const a = manga?.attributes || {};
  const links = a.links || {};
  const off = officialLinksOf(links);
  for (const lk of (alMedia?.externalLinks || [])) {
    if (lk?.url && (isOfficial(lk.url) || matchSite(lk.url)) && !off.some(x => x.url === lk.url)) {
      off.push({ site: lk.site || 'Trang gốc', url: lk.url });
    }
  }
  const candidateUrls = [raw, links.raw, links.engtl, ...off.map(x => x.url)].filter(Boolean);

  // Chạy song song: MangaDex Feed (vi/en), MangaDex Aggregate (toàn bộ chương 1→cuối mọi ngôn ngữ) & GigaViewer Series Atom
  const orig = a.originalLanguage;
  const langs = orig ? [...new Set([...CH_LANGS, orig])] : CH_LANGS;
  const langQ = langs.map(l => `translatedLanguage[]=${l}`).join('&');
  const feedBase = id ? `${MD}/manga/${id}/feed?${langQ}&order[chapter]=asc&limit=500&${RATING_ALL}&includeExternalUrl=1&includeEmptyPages=0&includeFuturePublishAt=0` : '';

  const [mdFeedRes, aggViRes, aggEnRes, aggAllRes, gigaRes] = await Promise.allSettled([
    id ? (async () => {
      const first = await getJSON(feedBase + '&offset=0', {}, 10000);
      let rows = first.data || [];
      const total = first.total || rows.length;
      if (total > 500) {
        const offs = []; for (let o = 500; o < Math.min(total, 2500); o += 500) offs.push(o);
        const rest = await pool(offs, 4, (o) => getJSON(feedBase + '&offset=' + o, {}, 10000));
        rest.forEach(r => { if (r && r.data) rows = rows.concat(r.data); });
      }
      return rows;
    })() : Promise.resolve([]),
    id ? getJSON(`${MD}/manga/${id}/aggregate?translatedLanguage[]=vi`, {}, 7000) : Promise.resolve(null),
    id ? getJSON(`${MD}/manga/${id}/aggregate?translatedLanguage[]=en`, {}, 7000) : Promise.resolve(null),
    id ? getJSON(`${MD}/manga/${id}/aggregate`, {}, 7000) : Promise.resolve(null),
    extractGigaViewerChapters(candidateUrls),
  ]);

  const byNum = new Map();
  const pushEntry = (numStr, entry) => {
    const v = parseFloat(numStr);
    if (isNaN(v)) return;
    const key = String(v);
    const cur = byNum.get(key);
    const score = (e) => (e.official ? 0 : 10) + (e.lang === 'raw' ? 0 : (LANG_PREF[e.lang] ?? 4));
    if (!cur) byNum.set(key, { best: entry, alts: [] });
    else {
      if (cur.best.url === entry.url) return;
      if (score(entry) < score(cur.best)) { cur.alts.push(cur.best); cur.best = entry; }
      else if (!cur.alts.some(x => x.url === entry.url)) cur.alts.push(entry);
    }
  };

  // 1) Official GigaViewer episodes
  if (gigaRes.status === 'fulfilled') {
    for (const g of gigaRes.value) pushEntry(g.n, g);
  }

  // 2) MangaDex feed chapters (kèm tên chương, ngày đăng, externalUrl chính thức)
  if (mdFeedRes.status === 'fulfilled') {
    for (const r of mdFeedRes.value) {
      const at = r.attributes;
      if (at.chapter == null) continue;
      if (at.pages === 0 && !at.externalUrl) continue;
      pushEntry(String(at.chapter), {
        n: String(at.chapter), v: parseFloat(at.chapter),
        title: at.title || '', lang: at.translatedLanguage, at: at.readableAt || at.publishAt,
        url: at.externalUrl || `https://mangadex.org/chapter/${r.id}`,
        official: !!at.externalUrl,
      });
    }
  }

  // 3) MangaDex Aggregate cho vi / en / toàn bộ ngôn ngữ (lấp đủ chương bị /feed cắt hoặc ngôn ngữ khác)
  const digestAgg = (aggObj, langTag) => {
    if (!aggObj || !aggObj.volumes) return;
    for (const vol of Object.values(aggObj.volumes)) {
      for (const ch of Object.values(vol.chapters || {})) {
        if (!ch || !ch.id || ch.isUnavailable || ch.chapter === 'none') continue;
        pushEntry(String(ch.chapter), {
          n: String(ch.chapter), v: parseFloat(ch.chapter),
          title: '', lang: langTag, at: null,
          url: `https://mangadex.org/chapter/${ch.id}`, official: false,
        });
      }
    }
  };
  if (aggViRes.status === 'fulfilled') digestAgg(aggViRes.value, 'vi');
  if (aggEnRes.status === 'fulfilled') digestAgg(aggEnRes.value, 'en');
  if (aggAllRes.status === 'fulfilled') digestAgg(aggAllRes.value, 'multi');

  const list = [...byNum.values()].map(({ best, alts }) => ({
    n: best.n, v: best.v,
    title: hasJapanese(best.title) ? jpToVi(best.title) : best.title,
    lang: best.lang, at: best.at, url: best.url, official: !!best.official,
    source: best.source || '',
    alts: alts.slice(0, 3).map(e => ({ lang: e.lang, url: e.url, official: !!e.official })),
  })).sort((x, y) => x.v - y.v);

  // 4) Tính ngưỡng 1 → mới nhất; áp dụng quy luật URL Naver/WEBTOON cho các chương nguyên còn thiếu hoặc fallback trang gốc
  const maxN = list.length ? Math.floor(list[list.length - 1].v) : 0;
  const last = Math.max(parseFloat(a.lastChapter) || 0, parseFloat(alMedia?.chapters) || 0, parseFloat(latest) || 0);
  const upper = Math.min(Math.max(maxN, Math.floor(last) || 0), 3000);
  const have = new Set(list.map(c => Math.floor(c.v) === c.v ? c.v : -1));
  const fallback = candidateUrls[0] || (id ? mdPage(id) : alMedia?.siteUrl || '');
  const filled = [];
  if (upper > 0 && upper <= 3000) {
    for (let i = 1; i <= upper; i++) {
      if (have.has(i)) continue;
      const rule = buildOfficialPatternUrl(candidateUrls, i);
      if (rule) {
        filled.push({ n: String(i), v: i, title: '', lang: 'raw', at: null, url: rule.url, official: true, source: rule.source, alts: [] });
      } else if (fallback) {
        filled.push({ n: String(i), v: i, title: '', lang: '', at: null, url: fallback, official: !!candidateUrls[0], missing: true, alts: [] });
      }
    }
  }
  const chapters = list.concat(filled).sort((x, y) => x.v - y.v);

  if (!chapters.length && !manga && !alMedia && !raw) {
    return { found: false, chapters: [], error: 'Chưa tìm thấy danh sách chương cho bộ truyện này.' };
  }

  return {
    found: true,
    series: {
      id: id || null,
      title: manga ? pickTitle(a) : (title || ''),
      titleVi: manga ? viTitle(a) : '',
      native: manga ? nativeOf(a) : (native || ''),
      cover: manga ? coverUrl(id, manga.relationships) : '',
      status: manga ? statusVi(a.status) : '',
      type: manga ? typeOf(orig) : 'Manga',
      url: id ? mdPage(id) : fallback,
      links: off,
      lastChapter: a.lastChapter || (upper ? String(upper) : ''),
      al: links.al || al || null, mal: links.mal || mal || null,
    },
    count: chapters.length,
    direct: chapters.filter(c => !c.missing).length,
    latest: chapters.length ? chapters[chapters.length - 1].n : '',
    at: new Date().toISOString(),
    chapters,
  };
}

/* ============================== 3. NEWS & TRUYỆN SẮP RA MẮT ============================== */
async function malNews() {
  const res = await fetch('https://myanimelist.net/rss/news.xml', { headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw new Error('MAL RSS ' + res.status);
  const xml = await res.text();
  const blocks = xml.split(/<item[ >]/i).slice(1);
  const items = blocks.map((b) => {
    const title = stripHtml(xmlTag(b, 'title'));
    const url = stripHtml(xmlTag(b, 'link'));
    const thumb = stripHtml(xmlTag(b, 'media:thumbnail')) || xmlAttr(b, 'media:thumbnail', 'url');
    const pub = xmlTag(b, 'pubDate');
    const summary = stripHtml(xmlTag(b, 'description')).slice(0, 320);
    return {
      id: 'mal-' + (url.match(/\/news\/(\d+)/)?.[1] || Math.random().toString(36).slice(2, 9)),
      title, summary, thumb, url, source: 'MyAnimeList News',
      at: pub && !isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : null,
      isManga: /manga|webtoon|manhwa|novel|serializ|chapter|volume|oneshot|jump|magazine|kodansha|shueisha|kadokawa|shogakukan|author|concludes/i.test(title + ' ' + summary),
    };
  });
  const prioritized = [
    ...items.filter(i => i.isManga),
    ...items.filter(i => !i.isManga),
  ];
  return prioritized.slice(0, 18);
}

async function alUpcomingAndDebuts() {
  const now = new Date();
  const d90 = new Date(now.getTime() - 90 * 86400000);
  const after = Number(`${d90.getUTCFullYear()}${String(d90.getUTCMonth() + 1).padStart(2, '0')}${String(d90.getUTCDate()).padStart(2, '0')}`);
  const fields = `id idMal siteUrl title{romaji english native} coverImage{large extraLarge} startDate{year month day} description(asHtml:false) genres countryOfOrigin format popularity staff(perPage:2,sort:RELEVANCE){edges{role node{name{full}}}} externalLinks{site url type}`;
  const query = `query($after:FuzzyDateInt){
    upcoming:Page(page:1,perPage:20){media(type:MANGA,status:NOT_YET_RELEASED,sort:[POPULARITY_DESC],isAdult:false){${fields}}}
    debuts:Page(page:1,perPage:12){media(type:MANGA,status:RELEASING,startDate_greater:$after,sort:[POPULARITY_DESC],isAdult:false){${fields}}}
  }`;
  const r = await getJSON(AL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: { after } }) }, 10000);
  const mapM = (m, kind) => {
    const d = m.startDate || {};
    const when = d.year ? [d.year, d.month && String(d.month).padStart(2, '0'), d.day && String(d.day).padStart(2, '0')].filter(Boolean).join('-') : '';
    const links = (m.externalLinks || []).filter(l => l.url && (isOfficial(l.url) || matchSite(l.url))).slice(0, 4).map(l => ({ site: l.site, url: l.url }));
    return {
      id: 'al-' + m.id,
      alId: m.id,
      idMal: m.idMal || null,
      kind,
      title: m.title.english || m.title.romaji || m.title.native || 'Không tên',
      native: m.title.native || m.title.romaji || '',
      cover: m.coverImage?.extraLarge || m.coverImage?.large || '',
      start: when,
      desc: stripHtml(m.description || '').slice(0, 320),
      genres: (m.genres || []).slice(0, 4),
      country: m.countryOfOrigin || 'JP',
      format: m.format || 'MANGA',
      popularity: m.popularity || 0,
      author: (m.staff?.edges || []).map(e => e.node?.name?.full).filter(Boolean).join(', '),
      url: links[0]?.url || m.siteUrl,
      siteUrl: m.siteUrl,
      links,
    };
  };
  return {
    upcoming: (r.data?.upcoming?.media || []).map(m => mapM(m, 'upcoming')),
    debuts: (r.data?.debuts?.media || []).map(m => mapM(m, 'debut')),
  };
}

/** Dịch EN→VI qua endpoint dịch Google công khai (có giới hạn ký tự + đồng thời 10 luồng). */
export async function translateVi(texts, limit = 10) {
  return pool(texts, limit, async (t) => {
    if (!t) return '';
    try {
      const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=vi&dt=t&q=${encodeURIComponent(t.slice(0, 750))}`;
      const r = await fetch(u, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(5500) });
      if (!r.ok) return t;
      const j = await r.json();
      return (j[0] || []).map(x => x[0]).join('') || t;
    } catch (_) { return t; }
  }).then(arr => arr.map((v, i) => (typeof v === 'string' ? v : texts[i])));
}

export async function buildNews() {
  const [malRes, alRes] = await Promise.allSettled([malNews(), alUpcomingAndDebuts()]);
  const news = malRes.status === 'fulfilled' ? malRes.value : [];
  const upcoming = alRes.status === 'fulfilled' ? alRes.value.upcoming : [];
  const debuts = alRes.status === 'fulfilled' ? alRes.value.debuts : [];

  // Gộp chung mọi chuỗi cần dịch trong 1 đợt để tổng thời gian dịch < 2 giây
  const topUp = upcoming.slice(0, 14);
  const topDeb = debuts.slice(0, 10);
  const bag = [
    ...news.map(n => n.title),
    ...news.map(n => n.summary),
    ...topUp.map(u => u.desc),
    ...topDeb.map(d => d.desc),
  ];
  const tr = await translateVi(bag, 12);
  let p = 0;
  news.forEach(n => { n.titleOrig = n.title; n.title = tr[p++]; });
  news.forEach(n => { n.summaryOrig = n.summary; n.summary = tr[p++]; });
  topUp.forEach(u => { u.descOrig = u.desc; u.desc = tr[p++]; });
  topDeb.forEach(d => { d.descOrig = d.desc; d.desc = tr[p++]; });

  return {
    news,
    upcoming: topUp,
    debuts: topDeb,
    errors: [
      malRes.status === 'rejected' ? 'news: ' + malRes.reason?.message : null,
      alRes.status === 'rejected' ? 'upcoming: ' + alRes.reason?.message : null,
    ].filter(Boolean),
    at: new Date().toISOString(),
  };
}
