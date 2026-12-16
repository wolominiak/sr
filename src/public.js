import { Router } from 'express';
import geoip from 'geoip-country';
import { html, raw } from './html.js';
import { getSettings, now } from './db.js';
import { cookies, limiter } from './auth.js';
import { norm } from './rules.js';
import { DESCRIPTIONS } from './descriptions.js';
import { icon, mark } from './icons.js';
import { jsonLd, crumbs, videoLd, videoEntry, isSearchBot } from './seo.js';

const PER_PAGE = 36;
const SORTS = { new: ['Newest', 'v.published_at DESC, v.id DESC'], popular: ['Most viewed', 'v.views DESC, v.id DESC'], long: ['Longest', 'v.duration DESC, v.id DESC'] };
export const REASONS = {
  consent: 'I am in this video and did not agree to it',
  minor: 'Someone may be under 18',
  illegal: 'Violence, hidden recording or other illegal content',
  copyright: 'I own the rights to this video',
  broken: 'The video does not play',
};

export const clock = (s) => (s ? [s >= 3600 && Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].filter((x) => x !== false)
  .map((x, i) => (i ? String(x).padStart(2, '0') : x)).join(':') : '');
const SEGMENTS = { straight: 'Straight', gay: 'Gay', trans: 'Trans' };
const today = () => Math.floor(now() / 86400);
/** W dziale nie powtarzamy jego nazwy: "Gay Bear" to po prostu "Bear". */
export const label = (c) => (c.segment === 'trans' ? c.name.replace(/^shemale\s+(?=\S)/i, '').replace(/shemale/gi, 'Trans') : c.segment === 'gay' ? c.name.replace(/^gay\s+(?=\S)/i, '') : c.name);
const num = (n) => Number(n).toLocaleString('en-US');

export function country(req) {
  if (process.env.CLOUDFLARE === '1') {
    const c = req.headers['cf-ipcountry'];
    if (c) { const region = req.headers['cf-region-code']; return [c.toUpperCase(), region && `${c}-${region}`.toUpperCase()].filter(Boolean); }
  }
  const c = geoip.lookup(clientIp(req))?.country;
  return c ? [c] : [];
}
export const clientIp = (req) => ((process.env.CLOUDFLARE === '1' && req.headers['cf-connecting-ip']) || req.ip || '').replace(/^::ffff:/, '');

export function publicRoutes(db, { isAdmin }) {
  const r = Router();
  const site = () => (process.env.SITE_URL || '').replace(/\/$/, '');
  const canReport = limiter(8, 3600000);
  const views = new Map();
  const flush = db.transaction(() => {
    for (const [id, n] of views) {
      db.prepare('UPDATE videos SET views = views + ? WHERE id = ?').run(n, id);
      db.prepare('INSERT INTO view_days VALUES (?, ?, ?) ON CONFLICT (day, video_id) DO UPDATE SET n = n + excluded.n').run(today(), id, n);
    }
    db.prepare('DELETE FROM view_days WHERE day < ?').run(today() - 30);
    views.clear();
  });
  const voted = limiter(1, 86400000);
  setInterval(() => { if (views.size) try { flush(); } catch { /* spróbujemy przy następnym razie */ } }, 10000).unref();

  const layout = (req, res, { title, description, body, current = '', path = null, noindex = false, gate = true, rail = true, ld = [] }) => {
    const s = res.locals.s, seg = res.locals.seg;
    const locked = gate && !res.locals.adult;
    const cats = rail ? db.prepare("SELECT * FROM categories WHERE status = 'active' AND video_count > 0 AND segment = ? ORDER BY video_count DESC, name LIMIT 22").all(seg) : [];
    const tab = (href, name, text) => html`<a href="${href}" class="${current === name ? 'on' : ''}">${icon(name)}<span>${text}</span></a>`;
    res.send(String(html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title ? `${title} - ${s.site_name}` : `${s.site_name} - ${s.tagline}`}</title>
<meta name="description" content="${description ?? s.tagline}">
<meta name="rating" content="adult"><meta name="rating" content="RTA-5042-1996-1400-1577-RTA">
<meta name="theme-color" content="#08171d">
${(noindex || s.public !== '1') && html`<meta name="robots" content="noindex">`}
${site() && path !== null && html`<link rel="canonical" href="${site() + path}">`}
${s.google_verify && html`<meta name="google-site-verification" content="${s.google_verify}">`}${s.bing_verify && html`<meta name="msvalidate.01" content="${s.bing_verify}">`}
<meta property="og:site_name" content="${s.site_name}"><meta property="og:title" content="${title ?? `${s.site_name} - ${s.tagline}`}"><meta property="og:description" content="${description ?? s.tagline}">${site() && path !== null && html`<meta property="og:url" content="${site() + path}">`}
${site() && s.public === '1' && ld.map(jsonLd)}
<link rel="icon" href="/static/icon.svg" type="image/svg+xml"><link rel="preload" href="/static/archivo.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/static/site.css?v=4"><script src="/static/site.js?v=4" defer></script>
${!locked && !res.locals.bot && raw(s.head_html)}</head>
<body class="${locked ? 'is-locked' : ''}">
${s.public !== '1' && html`<p class="draft">Wersja robocza: stronę widzisz tylko Ty. <a href="/admin">Panel</a></p>`}
<div class="page" ${locked && raw('inert')}>
<header class="top"><a class="logo" href="/" aria-label="${s.site_name}, home">${mark}<span>${s.site_name}</span></a>
<form class="search" action="/search" role="search"><input id="q" type="search" name="q" value="${current === 'search' ? req.query.q : ''}" placeholder="Search videos" aria-label="Search videos" maxlength="80"><button aria-label="Search">${icon('search')}</button></form>
<nav class="segs" aria-label="Section">${Object.entries(SEGMENTS).map(([k, t]) => html`<a href="/${k}" class="${k === seg ? 'on' : ''}">${t}</a>`)}</nav>
<a class="top-link" href="/favorites">${icon('favorites')}<span>Favorites</span></a></header>
<div class="shell ${rail ? '' : 'wide'}">${rail && html`<nav class="rail" aria-label="Categories">
<a href="/" class="${current === 'home' ? 'on' : ''}">Home</a><a href="/videos" class="${current === 'videos' ? 'on' : ''}">All videos</a><h2>Categories</h2>
${cats.map((c) => html`<a href="/c/${c.slug}" class="${current === c.slug ? 'on' : ''}"><span>${label(c)}</span><small>${num(c.video_count)}</small></a>`)}
<a href="/categories" class="${current === 'categories' ? 'on' : ''}">All categories</a></nav>`}
<main>${!locked && !res.locals.bot && s.ad_top && html`<div class="ad">${raw(s.ad_top)}</div>`}${body}</main></div>
<footer><div><p class="foot-name">${mark}<span>${s.site_name}</span></p><p>Everyone shown must be 18 or older. Something wrong? <a href="/report">Report it</a> and we hide the video while we check.</p></div>
<nav aria-label="Legal"><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/records">Age and consent records</a><a href="/report">Content removal</a></nav></footer>
<nav class="dock" aria-label="Main">${tab('/', 'home', 'Home')}${tab('/categories', 'categories', 'Categories')}${tab('/search', 'search', 'Search')}${tab('/favorites', 'favorites', 'Favorites')}</nav></div>
${locked && html`<div class="gate" role="dialog" aria-modal="true" aria-labelledby="gate-h"><form method="post" action="/age"><p class="gate-name">${mark}<span>${s.site_name}</span></p>
<h2 id="gate-h">Adults only</h2><p>This website contains sexually explicit videos. Enter only if you are at least 18 and of legal age where you live.</p>
<input type="hidden" name="next" value="${req.method === 'GET' ? req.originalUrl : '/'}"><button autofocus>I am 18 or older</button> <a href="https://www.google.com/">Leave</a></form></div>`}
</body></html>`));
  };

  const score = (v) => (v.likes + v.dislikes >= 3 ? `${Math.round((v.likes * 100) / (v.likes + v.dislikes))}%` : null);
  const card = (v, locked) => html`<li class="card" data-id="${v.id}"><a href="/v/${v.id}/${v.slug}"><span class="thumb">
${v.thumb_url && !locked && html`<img src="${v.thumb_url}" alt="" loading="lazy" width="320" height="240">`}
${v.duration && html`<time>${clock(v.duration)}</time>`}</span><span class="card-title">${v.title}</span></a>${!locked && html`<button class="fav" type="button" data-fav="${v.id}" aria-pressed="false" aria-label="Add to favorites">${icon('favorites')}</button>`}
${(v.views > 0 || score(v)) && html`<small>${[v.views > 0 && `${num(v.views)} views`, score(v) && `${score(v)} liked`].filter(Boolean).join(', ')}</small>`}</li>`;
  const grid = (list, res, cls = '') => html`<ul class="grid ${cls}">${list.map((v) => card(v, !res.locals.adult))}</ul>`;
  const section = (title, href, body) => html`<section class="block"><div class="head"><h2>${title}</h2>${href && html`<a href="${href}">See all</a>`}</div>${body}</section>`;
  const catTiles = (cats, res) => html`<ul class="tiles">${cats.map((c) => html`<li><a href="/c/${c.slug}">${c.thumb && res.locals.adult && html`<img src="${c.thumb}" alt="" loading="lazy" width="320" height="240">`}<span><b>${label(c)}</b><small>${num(c.video_count)}</small></span></a></li>`)}</ul>`;
  // Każda kategoria pokazuje inny kadr, dlatego sięgamy po kolejne filmy.
  const withThumbs = (cats) => { const used = new Set(); const q = db.prepare("SELECT v.thumb_url t FROM video_categories vc JOIN videos v ON v.id = vc.video_id WHERE vc.category_id = ? AND v.status = 'published' AND v.thumb_url IS NOT NULL ORDER BY vc.video_id DESC LIMIT 12");
    return cats.map((c) => { const all = q.all(c.id).map((x) => x.t); const t = all.find((x) => !used.has(x)) ?? all[0]; used.add(t); return { ...c, thumb: t }; }); };
  const link = (req, change) => {
    const q = new URLSearchParams(Object.entries(req.query).filter(([, v]) => typeof v === 'string'));
    for (const [k, v] of Object.entries(change)) v === null ? q.delete(k) : q.set(k, v);
    const out = q.toString();
    return req.path + (out ? `?${out}` : '');
  };
  const pager = (req, page, total) => {
    const pages = Math.min(Math.ceil(total / PER_PAGE), 1000);
    if (pages < 2) return null;
    const show = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
    return html`<nav class="pager" aria-label="Pages">${page > 1 && html`<a href="${link(req, { page: page === 2 ? null : page - 1 })}" rel="prev">Previous</a>`}
${show.map((p) => (p === page ? html`<b aria-current="page">${p}</b>` : html`<a href="${link(req, { page: p === 1 ? null : p })}">${p}</a>`))}
${page < pages && html`<a href="${link(req, { page: page + 1 })}" rel="next">Next</a>`}</nav>`;
  };
  const sorter = (req, sort) => html`<nav class="sort" aria-label="Sort">${Object.entries(SORTS).map(([k, [label]]) => html`<a href="${link(req, { sort: k === 'new' ? null : k, page: null })}" class="${k === sort ? 'on' : ''}">${label}</a>`)}</nav>`;
  const pageNo = (req) => Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), 1000);
  const sortOf = (req) => (Object.hasOwn(SORTS, String(req.query.sort)) ? req.query.sort : 'new');
  const short = (t) => { if (t.length <= 170) return t; const i = t.lastIndexOf('. ', 170); return i > 60 ? t.slice(0, i + 1) : `${t.slice(0, t.lastIndexOf(' ', 165))}...`; };
  const paged = (title, page) => (page > 1 ? `${title}, page ${page}` : title);
  const base = (req, page) => req.path + (page > 1 ? `?page=${page}` : '');
  /** Opis kategorii z jej własnych danych, liczony z ostatnich 400 filmów i trzymany godzinę. */
  const facts = new Map();
  const aboutCategory = (cat) => {
    const hit = facts.get(cat.id);
    if (hit && hit.until > now()) return hit;
    const ids = db.prepare("SELECT v.id, v.duration FROM video_categories vc JOIN videos v ON v.id = vc.video_id WHERE vc.category_id = ? AND v.status = 'published' ORDER BY vc.video_id DESC LIMIT 400").all(cat.id);
    const near = ids.length ? db.prepare(`SELECT c.*, count(*) shared FROM video_categories vc JOIN categories c ON c.id = vc.category_id
      WHERE vc.video_id IN (${ids.map(() => '?').join(',')}) AND c.id != ? AND c.status = 'active' AND c.video_count > 0 AND c.segment = ? GROUP BY c.id ORDER BY shared * 1.0 / sqrt(c.video_count) DESC LIMIT 8`).all(...ids.map((x) => x.id), cat.id, cat.segment) : [];
    const times = ids.map((x) => x.duration).filter(Boolean).sort((a, b) => a - b);
    const out = { near, minutes: times.length ? Math.max(1, Math.round(times[times.length >> 1] / 60)) : null, until: now() + 3600 };
    facts.set(cat.id, out);
    return out;
  };
  const missing = (req, res, code = 404) => { res.status(code); layout(req, res, { title: 'Not found', noindex: true, body: html`<h1>This page is not available</h1><p>The video may have been removed. <a href="/">Browse all videos</a></p>` }); };

  r.use(async (req, res, next) => {
    const s = res.locals.s = getSettings(db);
    const c = cookies(req);
    res.locals.adult = c.age === '1';
    res.locals.seg = Object.hasOwn(SEGMENTS, c.seg ?? '') ? c.seg : 'straight';
    const ads = s.ad_top || s.ad_player || s.ad_side || s.head_html;
    res.set('Content-Security-Policy', ["default-src 'self'", "img-src https: data: 'self'", "style-src 'self' 'unsafe-inline'", 'frame-src https:',
      ads ? "script-src 'self' 'unsafe-inline' https:" : "script-src 'self'", ads ? "connect-src 'self' https:" : "connect-src 'self'",
      ads ? "media-src https:" : "media-src 'self'", "frame-ancestors 'self'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"].join('; '));
    res.set('Cache-Control', 'private, no-store');
    if (isAdmin(req)) return next();
    if (s.public !== '1') return res.status(503).set('X-Robots-Tag', 'noindex').send(String(html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${s.site_name}</title><link rel="stylesheet" href="/static/site.css"><body><div class="plain"><h1>${s.site_name}</h1><p>This website is not open yet.</p></div></body></html>`));
    // Zgłoszenia i dokumenty muszą działać także z zablokowanych krajów.
    if (/^\/(report|terms|privacy|records|robots\.txt)/.test(req.path)) return next();
    const blocked = s.blocked_countries.toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (country(req).some((x) => blocked.includes(x))) {
      return res.status(451).send(String(html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${s.site_name}</title><link rel="stylesheet" href="/static/site.css"><body><div class="plain"><h1>Not available in your country</h1><p>Local law requires age verification that this website does not offer.</p><p><a href="/report">Report content</a></p></div></body></html>`));
    }
    // Google prosi, żeby potwierdzony robot widział stronę bez pytania o wiek. Reklam i wyświetleń mu nie liczymy.
    if (!res.locals.adult && await isSearchBot(req.headers['user-agent'], clientIp(req))) res.locals.adult = res.locals.bot = true;
    next();
  });

  r.post('/age', (req, res) => {
    res.cookie('age', '1', { maxAge: 30 * 86400000, httpOnly: true, sameSite: 'lax', secure: req.secure });
    const next = String(req.body.next ?? '/');
    res.redirect(303, /^\/(?![/\\])/.test(next) ? next : '/');
  });

  for (const seg of Object.keys(SEGMENTS)) r.get(`/${seg}`, (req, res) => {
    res.cookie('seg', seg, { maxAge: 365 * 86400000, httpOnly: true, sameSite: 'lax', secure: req.secure });
    if (seg === 'straight') return res.redirect(302, '/');
    res.locals.seg = seg; home(req, res, `/${seg}`);
  });
  r.get('/', (req, res) => (res.locals.seg === 'straight' ? home(req, res, '/') : res.redirect(302, `/${res.locals.seg}`)));

  function home(req, res, path) {
    const seg = res.locals.seg;
    const top = (order, n) => db.prepare(`SELECT * FROM videos v WHERE segment = ? AND status = 'published' ORDER BY ${order} LIMIT ?`).all(seg, n);
    const trending = db.prepare(`SELECT v.* FROM (SELECT video_id, sum(n) s FROM view_days WHERE day > ? GROUP BY video_id) t JOIN videos v ON v.id = t.video_id
      WHERE v.status = 'published' AND v.segment = ? ORDER BY t.s DESC, v.id DESC LIMIT 12`).all(today() - 7, seg);
    const cats = withThumbs(db.prepare("SELECT * FROM categories WHERE status = 'active' AND segment = ? AND video_count > 0 ORDER BY video_count DESC, name LIMIT 12").all(seg));
    const fresh = top(SORTS.new[1], trending.length >= 6 ? 18 : 24);
    const title = seg === 'straight' ? null : `${SEGMENTS[seg]} videos`;
    layout(req, res, { title, current: 'home', path, ld: path === '/' ? [{ '@context': 'https://schema.org', '@type': 'WebSite', name: res.locals.s.site_name, url: `${site()}/` }] : [], body: html`<h1 class="sr">${res.locals.s.site_name}: ${title ?? 'videos'}</h1>
${!fresh.length && html`<p>No videos in this section yet.</p>`}
${trending.length >= 6 && section('Trending this week', '/videos?sort=popular', grid(trending, res))}
${fresh.length > 0 && section('New videos', '/videos', grid(fresh, res))}
${cats.length > 0 && section('Popular categories', '/categories', catTiles(cats, res))}
${fresh.length >= 24 - 6 && section('Full length', '/videos?sort=long', grid(top(SORTS.long[1], 12), res))}` });
  }

  r.get('/videos', (req, res) => {
    const page = pageNo(req), sort = sortOf(req), seg = res.locals.seg;
    const total = db.prepare("SELECT count(*) n FROM videos WHERE segment = ? AND status = 'published'").get(seg).n;
    const list = db.prepare(`SELECT * FROM videos v WHERE segment = ? AND status = 'published' ORDER BY ${SORTS[sort][1]} LIMIT ? OFFSET ?`).all(seg, PER_PAGE, (page - 1) * PER_PAGE);
    layout(req, res, { title: paged(seg === 'straight' ? 'All videos' : `All ${SEGMENTS[seg]} videos`, page), current: 'videos', path: base(req, page), noindex: sort !== 'new', body: html`<div class="head"><h1>All videos</h1>${sorter(req, sort)}</div>${list.length ? grid(list, res) : html`<p>No videos yet.</p>`}${pager(req, page, total)}` });
  });

  r.get('/c/:slug', (req, res) => {
    const cat = db.prepare("SELECT * FROM categories WHERE slug = ? AND status = 'active'").get(req.params.slug);
    if (!cat) return missing(req, res);
    res.locals.seg = cat.segment;
    const name = cat.segment === 'straight' ? cat.name : `${SEGMENTS[cat.segment]} ${label(cat)}`.replace(/^(\w+) \1$/i, '$1');
    const page = pageNo(req), sort = sortOf(req);
    const list = db.prepare(`SELECT v.* FROM video_categories vc JOIN videos v ON v.id = vc.video_id WHERE vc.category_id = ? AND v.status = 'published' ORDER BY ${SORTS[sort][1]} LIMIT ? OFFSET ?`).all(cat.id, PER_PAGE, (page - 1) * PER_PAGE);
    const about = aboutCategory(cat);
    const written = cat.description || DESCRIPTIONS[cat.slug];
    const size = `${num(cat.video_count)} ${name} videos${about.minutes ? `, typically around ${about.minutes} minutes long` : ''}.`;
    const intro = written ? `${written} ${size}` : `Browse ${size}${about.near.length > 2 ? ` Often found together with ${about.near.slice(0, 3).map(label).join(', ')}.` : ''}`;
    layout(req, res, { title: paged(`${name} videos`, page), description: paged(short(intro), page), current: cat.slug, path: base(req, page), noindex: !list.length || sort !== 'new',
      ld: [crumbs(site(), [[res.locals.s.site_name, cat.segment === 'straight' ? '/' : `/${cat.segment}`], ['Categories', '/categories'], [name, `/c/${cat.slug}`]])],
      body: html`<div class="head"><h1>${name} <small>${num(cat.video_count)}</small></h1>${sorter(req, sort)}</div>${page === 1 && html`<p class="intro">${intro}</p>`}${list.length ? grid(list, res) : html`<p>No videos in this category yet.</p>`}${pager(req, page, cat.video_count)}${about.near.length > 0 && html`<h2 class="gap">Related categories</h2><p class="chips">${about.near.map((c) => html`<a href="/c/${c.slug}">${label(c)}</a>`)}</p>`}` });
  });

  r.get('/categories', (req, res) => {
    const cats = db.prepare("SELECT * FROM categories WHERE status = 'active' AND segment = ? AND video_count > 0 ORDER BY video_count DESC").all(res.locals.seg);
    const letters = new Map();
    for (const c of [...cats].sort((a, b) => label(a).localeCompare(label(b)))) { const l = label(c)[0].toUpperCase(); letters.set(l, [...(letters.get(l) ?? []), c]); }
    layout(req, res, { title: 'Categories', current: 'categories', path: '/categories', rail: false, body: html`<div class="head"><h1>Categories</h1></div>${!cats.length && html`<p>No categories in this section yet.</p>`}${catTiles(withThumbs(cats.slice(0, 18)), res)}
${cats.length > 18 && html`<h2 class="gap">All categories, A to Z</h2><div class="az">${[...letters].map(([l, list]) => html`<section><h3>${l}</h3>${list.map((c) => html`<a href="/c/${c.slug}">${label(c)} <small>${num(c.video_count)}</small></a>`)}</section>`)}</div>`}` });
  });

  r.get('/search', (req, res) => {
    const q = String(req.query.q ?? '').slice(0, 80).trim();
    const words = norm(q).split(' ').filter(Boolean).slice(0, 8);
    const page = pageNo(req), seg = res.locals.seg;
    let list = [], total = 0, cats = [];
    if (words.length) {
      const match = words.map((w) => `"${w}"*`).join(' ');
      total = db.prepare("SELECT count(*) n FROM videos_fts f JOIN videos v ON v.id = f.rowid WHERE videos_fts MATCH ? AND v.status = 'published' AND v.segment = ?").get(match, seg).n;
      list = db.prepare("SELECT v.* FROM videos_fts f JOIN videos v ON v.id = f.rowid WHERE videos_fts MATCH ? AND v.status = 'published' AND v.segment = ? ORDER BY rank LIMIT ? OFFSET ?").all(match, seg, PER_PAGE, (page - 1) * PER_PAGE);
      cats = db.prepare("SELECT * FROM categories WHERE status = 'active' AND video_count > 0 AND segment = ? ORDER BY video_count DESC").all(seg).filter((c) => words.some((w) => w.length > 2 && norm(label(c)).split(' ').some((x) => x.startsWith(w)))).slice(0, 8);
    } else cats = db.prepare("SELECT * FROM categories WHERE status = 'active' AND video_count > 0 AND segment = ? ORDER BY video_count DESC LIMIT 20").all(seg);
    layout(req, res, { title: q ? `Search: ${q}` : 'Search', current: 'search', noindex: true, body: html`<div class="head"><h1>${q ? html`Results for "${q}"` : 'Search'}</h1>${q && html`<p>${num(total)} videos</p>`}</div>
${!q && html`<p>Type a word above, or start with a popular category.</p>`}${cats.length > 0 && html`<p class="chips gap-b">${cats.map((c) => html`<a href="/c/${c.slug}">${label(c)}</a>`)}</p>`}
${list.length ? grid(list, res) : q && html`<p>Nothing matches. Try a shorter word or <a href="/categories">browse categories</a>.</p>`}${pager(req, page, total)}` });
  });

  r.get('/favorites', (req, res) => layout(req, res, { title: 'Favorites', current: 'favorites', noindex: true, rail: false, body: html`<div class="head"><h1>Favorites</h1></div>
<p data-fav-empty>Tap the heart on any video to keep it here. Favorites are saved only in this browser.</p><div data-fav-list></div>` }));
  r.get('/favorites/list', (req, res) => {
    const ids = [...new Set(String(req.query.ids ?? '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 200);
    const found = new Map(ids.length ? db.prepare(`SELECT * FROM videos WHERE status = 'published' AND id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((v) => [v.id, v]) : []);
    res.send(String(res.locals.adult ? grid(ids.map((i) => found.get(i)).filter(Boolean), res) : ''));
  });

  r.post('/vote', (req, res) => {
    const id = Number(req.body.id) || 0, col = req.body.v === 'up' ? 'likes' : req.body.v === 'down' ? 'dislikes' : null;
    const v = res.locals.adult && col && db.prepare("SELECT id FROM videos WHERE id = ? AND status = 'published'").get(id);
    if (!v) return res.status(400).json({ error: 'Not possible' });
    if (voted(`${clientIp(req)}:${id}`)) db.prepare(`UPDATE videos SET ${col} = ${col} + 1 WHERE id = ?`).run(id);
    res.json(db.prepare('SELECT likes, dislikes FROM videos WHERE id = ?').get(id));
  });

  r.get('/v/:id/:slug?', (req, res) => {
    const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(Number(req.params.id) || 0);
    if (!v || v.status !== 'published') return missing(req, res, v?.status === 'removed' ? 410 : 404);
    if (req.params.slug !== v.slug) return res.redirect(301, `/v/${v.id}/${v.slug}`);
    res.locals.seg = v.segment;
    if (res.locals.adult && !res.locals.bot) views.set(v.id, (views.get(v.id) ?? 0) + 1);
    const cats = db.prepare("SELECT c.* FROM video_categories vc JOIN categories c ON c.id = vc.category_id WHERE vc.video_id = ? AND c.status = 'active' ORDER BY c.video_count").all(v.id);
    // Podobne: najwięcej wspólnych kategorii wśród najbliższych filmów z trzech najrzadszych kategorii.
    const pool = new Map();
    for (const c of cats.slice(0, 3)) for (const x of db.prepare('SELECT video_id id FROM video_categories WHERE category_id = ? AND video_id != ? ORDER BY abs(video_id - ?) LIMIT 60').all(c.id, v.id, v.id)) pool.set(x.id, (pool.get(x.id) ?? 0) + 1);
    const best = [...pool].sort((a, b) => b[1] - a[1] || Math.abs(a[0] - v.id) - Math.abs(b[0] - v.id)).map(([id]) => id).slice(0, 60);
    let related = best.length ? db.prepare(`SELECT * FROM videos WHERE status = 'published' AND segment = ? AND id IN (${best.map(() => '?').join(',')})`).all(v.segment, ...best).sort((a, b) => best.indexOf(a.id) - best.indexOf(b.id)) : [];
    if (related.length < 8) related = related.concat(db.prepare("SELECT * FROM videos WHERE status = 'published' AND segment = ? AND id != ? ORDER BY published_at DESC, id DESC LIMIT 20").all(v.segment, v.id).filter((x) => !related.some((y) => y.id === x.id)));
    const side = related.slice(0, 7), more = related.slice(7, 25), next = related[0];
    const s = res.locals.bot ? { ...res.locals.s, ad_player: '', ad_side: '' } : res.locals.s, open = res.locals.adult;
    const tags = v.tags.split(', ').filter(Boolean).slice(0, 15);
    const about = v.description ? short(v.description) : `${v.title}.${v.duration ? ` ${clock(v.duration)} long.` : ''}${cats.length ? ` Categories: ${cats.slice(0, 6).map(label).join(', ')}.` : ''}`;
    const main = cats.find((c) => c.segment === v.segment);
    const links = cats.slice(0, 4).map((c) => html`<a href="/c/${c.slug}">${label(c)}</a>`);
    const listed = links.map((l, i) => html`${i > 0 && (i === links.length - 1 ? ' and ' : ', ')}${l}`);
    const long = v.duration ? (v.duration < 90 ? `${v.duration} seconds` : `${Math.round(v.duration / 60)} minutes`) : null;
    const added = new Date((v.published_at ?? v.created_at) * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const auto = [html`${long ? `Running time is about ${long}. ` : ''}Added on ${added}${links.length > 0 && html` and filed under ${listed}`}.`,
      html`Added on ${added}${long && `, this video runs for about ${long}`}.${links.length > 0 && html` You can find more like it in ${listed}.`}`,
      html`${links.length > 0 && html`Part of our ${listed} ${links.length > 1 ? 'sections' : 'section'}. `}${long && `It runs for about ${long}. `}Added on ${added}.`][v.id % 3];
    layout(req, res, { title: v.title, description: about, ld: [videoLd(site(), v, about), crumbs(site(), [[s.site_name, v.segment === 'straight' ? '/' : `/${v.segment}`], ...(main ? [[label(main), `/c/${main.slug}`]] : []), [v.title, `/v/${v.id}/${v.slug}`]])], path: `/v/${v.id}/${v.slug}`, rail: false, body: html`
<div class="watch"><article><div class="player">${open && html`<iframe src="${v.embed_url}" title="${v.title}" allow="fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe>`}</div>
<h1>${v.title}</h1><div class="bar"><p class="meta"><span>${num(v.views)} views</span>${v.duration && html`<span>${clock(v.duration)}</span>`}</p>
<div class="acts">${open && html`<button type="button" data-vote="up" data-id="${v.id}" aria-label="Like">${icon('up')}<span>${num(v.likes)}</span></button><button type="button" data-vote="down" data-id="${v.id}" aria-label="Dislike">${icon('down')}<span>${num(v.dislikes)}</span></button>
<button type="button" data-fav="${v.id}" aria-pressed="false" aria-label="Add to favorites">${icon('favorites')}<span>Favorite</span></button>`}<a href="/report?v=${v.id}">${icon('flag')}<span>Report</span></a>${next && html`<a class="next" href="/v/${next.id}/${next.slug}" rel="next"><span>Next</span>${icon('next')}</a>`}</div></div>
${v.description && html`<p class="about">${v.description}</p>`}<p class="about soft">${auto}</p>
<p class="chips">${cats.map((c) => html`<a href="/c/${c.slug}">${label(c)}</a>`)}${tags.map((t) => html`<a class="tag" href="/search?q=${encodeURIComponent(t)}">${t}</a>`)}</p>
${open && s.ad_player && html`<div class="ad">${raw(s.ad_player)}</div>`}</article>
<aside>${open && s.ad_side && html`<div class="ad">${raw(s.ad_side)}</div>`}${side.length > 0 && html`<h2>Up next</h2>${grid(side, res, 'list')}`}</aside></div>
${more.length > 0 && section('More like this', null, grid(more, res))}` });
  });

  r.get('/report', (req, res) => {
    const v = db.prepare('SELECT id, title FROM videos WHERE id = ?').get(Number(req.query.v) || 0);
    layout(req, res, { title: 'Report content', noindex: true, gate: false, rail: false, body: html`<div class="text"><h1>Report content</h1>
${req.query.sent ? html`<p class="ok">Thank you. We have received your report${req.query.sent === '2' ? ' and hidden the video while we check it' : ''}.</p>` : html`
<p>When a report concerns consent, age, illegal content or copyright, the video is hidden straight away while we check it.</p>
<form method="post" action="/report" class="form">${v ? html`<p><b>${v.title}</b></p><input type="hidden" name="video_id" value="${v.id}">` : html`<label>Address of the video<input name="url" required maxlength="300" placeholder="https://"></label>`}
<fieldset><legend>What is wrong?</legend>${Object.entries(REASONS).map(([k, t]) => html`<label class="radio"><input type="radio" name="reason" value="${k}" required> ${t}</label>`)}</fieldset>
<label>Details (optional)<textarea name="details" rows="4" maxlength="2000"></textarea></label>
<label>Email, if you want a reply (optional)<input type="email" name="email" maxlength="200"></label>
<label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label><button>Send report</button></form>`}
${res.locals.s.contact_email && html`<p>You can also write to <a href="mailto:${res.locals.s.contact_email}">${res.locals.s.contact_email}</a>.</p>`}</div>` });
  });

  r.post('/report', (req, res) => {
    const b = req.body;
    if (b.website) return res.redirect(303, '/report?sent=1');
    if (!canReport(clientIp(req))) { res.status(429); return layout(req, res, { title: 'Too many reports', noindex: true, gate: false, body: html`<h1>Too many reports</h1><p>Please try again in an hour, or contact us by email.</p>` }); }
    if (!Object.hasOwn(REASONS, String(b.reason))) return res.redirect(303, '/report');
    const id = Number(b.video_id) || Number(/\/v\/(\d+)/.exec(String(b.url ?? ''))?.[1]) || null;
    const v = id && db.prepare('SELECT id, status FROM videos WHERE id = ?').get(id);
    db.prepare('INSERT INTO reports (video_id, url, reason, details, email, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(v ? id : null, String(b.url ?? '').slice(0, 300), b.reason, String(b.details ?? '').slice(0, 2000), String(b.email ?? '').slice(0, 200), now());
    const hide = v && b.reason !== 'broken';
    if (hide && ['published', 'pending'].includes(v.status)) {
      db.prepare("UPDATE videos SET status = 'hidden', status_reason = 'report' WHERE id = ?").run(id);
      // Pełne przeliczenie przy milionie filmów trwa kilkanaście sekund, tu wystarczy odjąć jeden.
      if (v.status === 'published') db.prepare('UPDATE categories SET video_count = max(0, video_count - 1) WHERE id IN (SELECT category_id FROM video_categories WHERE video_id = ?)').run(id);
    }
    res.redirect(303, `/report?sent=${hide ? 2 : 1}`);
  });

  for (const [path, key, title] of [['/terms', 'page_terms', 'Terms'], ['/privacy', 'page_privacy', 'Privacy'], ['/records', 'page_records', 'Age and consent records']]) {
    r.get(path, (req, res) => layout(req, res, { title, path, gate: false, rail: false, body: html`<div class="text"><h1>${title}</h1>${res.locals.s[key].split(/\n\s*\n/).map((p) => html`<p>${p}</p>`)}</div>` }));
  }

  r.get('/robots.txt', (req, res) => res.type('text').send(res.locals.s.public === '1' ? `User-agent: *\nDisallow: /admin\nDisallow: /search\nDisallow: /report\n${site() ? `Sitemap: ${site()}/sitemap.xml\n` : ''}` : 'User-agent: *\nDisallow: /\n'));
  const PART = 10000;
  const xml = (res, body) => res.set('Cache-Control', 'public, max-age=3600').type('xml').send(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
  r.get('/sitemap.xml', (req, res) => {
    const n = db.prepare('SELECT coalesce(max(id), 0) n FROM videos').get().n;
    const any = db.prepare("SELECT 1 FROM videos WHERE id > ? AND id <= ? AND status = 'published' LIMIT 1");
    const parts = ['categories', ...Array.from({ length: Math.ceil(n / PART) }, (_, i) => i).filter((i) => any.get(i * PART, (i + 1) * PART))];
    xml(res, `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${parts.map((p) => `<sitemap><loc>${site()}/sitemap-${p}.xml</loc></sitemap>`).join('')}</sitemapindex>`);
  });
  r.get('/sitemap-:part.xml', (req, res) => {
    const p = req.params.part;
    if (p === 'categories') {
      const urls = ['/', '/gay', '/trans', '/videos', '/categories', ...db.prepare("SELECT slug FROM categories WHERE status = 'active' AND video_count > 0").all().map((c) => `/c/${c.slug}`)];
      return xml(res, `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${site()}${u}</loc></url>`).join('')}</urlset>`);
    }
    if (!/^\d{1,6}$/.test(p)) return missing(req, res);
    const list = db.prepare("SELECT * FROM videos WHERE id > ? AND id <= ? AND status = 'published'").all(p * PART, (Number(p) + 1) * PART);
    if (!list.length) return missing(req, res);
    xml(res, `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">${list.map((v) => videoEntry(site(), v)).join('')}</urlset>`);
  });
  r.use((req, res) => missing(req, res));
  return r;
}
