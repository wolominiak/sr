import { Router } from 'express';
import geoip from 'geoip-country';
import { html, raw } from './html.js';
import { getSettings, now, recount } from './db.js';
import { cookies, limiter } from './auth.js';
import { norm } from './rules.js';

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
  const flush = db.transaction(() => { for (const [id, n] of views) db.prepare('UPDATE videos SET views = views + ? WHERE id = ?').run(n, id); views.clear(); });
  setInterval(() => { if (views.size) try { flush(); } catch { /* spróbujemy przy następnym razie */ } }, 10000).unref();

  const layout = (req, res, { title, description, body, current = '', path = null, noindex = false, gate = true }) => {
    const s = res.locals.s;
    const locked = gate && !res.locals.adult;
    const cats = db.prepare("SELECT name, slug, video_count FROM categories WHERE status = 'active' AND video_count > 0 ORDER BY video_count DESC, name LIMIT 24").all();
    res.send(String(html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title ? `${title} - ${s.site_name}` : `${s.site_name} - ${s.tagline}`}</title>
<meta name="description" content="${description ?? s.tagline}">
<meta name="rating" content="adult"><meta name="rating" content="RTA-5042-1996-1400-1577-RTA">
<meta name="theme-color" content="#0d2129">
${(noindex || s.public !== '1') && html`<meta name="robots" content="noindex">`}
${site() && path !== null && html`<link rel="canonical" href="${site() + path}">`}
<link rel="icon" href="/static/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/static/site.css">
${!locked && raw(s.head_html)}</head>
<body class="${locked ? 'is-locked' : ''}">
${s.public !== '1' && html`<p class="draft">Wersja robocza: stronę widzisz tylko Ty. <a href="/admin">Panel</a></p>`}
<div class="page" ${locked && raw('inert')}>
<header class="top"><a class="logo" href="/">${s.site_name}</a>
<form class="search" action="/search" role="search"><input type="search" name="q" value="${current === 'search' ? req.query.q : ''}" placeholder="Search videos" aria-label="Search videos" maxlength="80"><button>Search</button></form>
<a class="top-link" href="/categories">Categories</a></header>
<div class="shell"><nav class="rail" aria-label="Categories">
<a href="/" class="${current === 'home' ? 'on' : ''}">All videos</a>
${cats.map((c) => html`<a href="/c/${c.slug}" class="${current === c.slug ? 'on' : ''}"><span>${c.name}</span><small>${num(c.video_count)}</small></a>`)}
${cats.length === 24 && html`<a href="/categories">See all</a>`}
</nav><main>${!locked && s.ad_top && html`<div class="ad">${raw(s.ad_top)}</div>`}${body}</main></div>
<footer><p>All persons shown must be 18 or older. <a href="/report">Report content</a></p>
<p><a href="/terms">Terms</a> <a href="/privacy">Privacy</a> <a href="/records">Age and consent records</a> <a href="/report">Content removal</a></p></footer></div>
${locked && html`<div class="gate" role="dialog" aria-modal="true" aria-labelledby="gate-h"><form method="post" action="/age"><p class="gate-name">${s.site_name}</p>
<h2 id="gate-h">Adults only</h2><p>This website contains sexually explicit videos. Enter only if you are at least 18 and of legal age where you live.</p>
<input type="hidden" name="next" value="${req.method === 'GET' ? req.originalUrl : '/'}"><button autofocus>I am 18 or older</button> <a href="https://www.google.com/">Leave</a></form></div>`}
</body></html>`));
  };

  const card = (v, locked) => html`<li class="card"><a href="/v/${v.id}/${v.slug}"><span class="thumb">
${v.thumb_url && !locked && html`<img src="${v.thumb_url}" alt="" loading="lazy" width="320" height="180">`}
${v.duration && html`<time>${clock(v.duration)}</time>`}</span><span class="card-title">${v.title}</span></a>${v.views > 0 && html`<small>${num(v.views)} views</small>`}</li>`;
  const grid = (list, res) => html`<ul class="grid">${list.map((v) => card(v, !res.locals.adult))}</ul>`;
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
  const missing = (req, res, code = 404) => { res.status(code); layout(req, res, { title: 'Not found', noindex: true, body: html`<h1>This page is not available</h1><p>The video may have been removed. <a href="/">Browse all videos</a></p>` }); };

  r.use((req, res, next) => {
    const s = res.locals.s = getSettings(db);
    const c = cookies(req);
    res.locals.adult = c.age === '1';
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
    next();
  });

  r.post('/age', (req, res) => {
    res.cookie('age', '1', { maxAge: 30 * 86400000, httpOnly: true, sameSite: 'lax', secure: req.secure });
    const next = String(req.body.next ?? '/');
    res.redirect(303, /^\/(?![/\\])/.test(next) ? next : '/');
  });

  r.get('/', (req, res) => {
    const page = pageNo(req), sort = sortOf(req);
    const total = db.prepare("SELECT count(*) n FROM videos WHERE status = 'published'").get().n;
    const list = db.prepare(`SELECT * FROM videos v WHERE status = 'published' ORDER BY ${SORTS[sort][1]} LIMIT ? OFFSET ?`).all(PER_PAGE, (page - 1) * PER_PAGE);
    layout(req, res, { current: 'home', path: link(req, {}), body: html`<div class="head"><h1>All videos</h1>${sorter(req, sort)}</div>${list.length ? grid(list, res) : html`<p>No videos yet.</p>`}${pager(req, page, total)}` });
  });

  r.get('/c/:slug', (req, res) => {
    const cat = db.prepare("SELECT * FROM categories WHERE slug = ? AND status = 'active'").get(req.params.slug);
    if (!cat) return missing(req, res);
    const page = pageNo(req), sort = sortOf(req);
    const list = db.prepare(`SELECT v.* FROM video_categories vc JOIN videos v ON v.id = vc.video_id WHERE vc.category_id = ? AND v.status = 'published' ORDER BY ${SORTS[sort][1]} LIMIT ? OFFSET ?`).all(cat.id, PER_PAGE, (page - 1) * PER_PAGE);
    layout(req, res, { title: `${cat.name} videos`, description: `${num(cat.video_count)} ${cat.name} videos on ${res.locals.s.site_name}.`, current: cat.slug, path: link(req, {}), noindex: !list.length,
      body: html`<div class="head"><h1>${cat.name}</h1>${sorter(req, sort)}</div>${list.length ? grid(list, res) : html`<p>No videos in this category yet.</p>`}${pager(req, page, cat.video_count)}` });
  });

  r.get('/categories', (req, res) => {
    const cats = db.prepare(`SELECT c.*, (SELECT v.thumb_url FROM video_categories vc JOIN videos v ON v.id = vc.video_id WHERE vc.category_id = c.id AND v.status = 'published' ORDER BY v.id DESC LIMIT 1) thumb
      FROM categories c WHERE c.status = 'active' AND c.video_count > 0 ORDER BY c.name COLLATE NOCASE`).all();
    layout(req, res, { title: 'Categories', current: 'categories', path: '/categories', body: html`<div class="head"><h1>Categories</h1></div><ul class="grid grid-cats">${cats.map((c) => html`<li class="card"><a href="/c/${c.slug}"><span class="thumb">${c.thumb && res.locals.adult && html`<img src="${c.thumb}" alt="" loading="lazy" width="320" height="180">`}</span><span class="card-title">${c.name}</span></a><small>${num(c.video_count)} videos</small></li>`)}</ul>` });
  });

  r.get('/search', (req, res) => {
    const q = String(req.query.q ?? '').slice(0, 80).trim();
    const words = norm(q).split(' ').filter(Boolean).slice(0, 8);
    const page = pageNo(req);
    let list = [], total = 0;
    if (words.length) {
      const match = words.map((w) => `"${w}"*`).join(' ');
      total = db.prepare("SELECT count(*) n FROM videos_fts f JOIN videos v ON v.id = f.rowid WHERE videos_fts MATCH ? AND v.status = 'published'").get(match).n;
      list = db.prepare("SELECT v.* FROM videos_fts f JOIN videos v ON v.id = f.rowid WHERE videos_fts MATCH ? AND v.status = 'published' ORDER BY rank LIMIT ? OFFSET ?").all(match, PER_PAGE, (page - 1) * PER_PAGE);
    }
    layout(req, res, { title: q ? `Search: ${q}` : 'Search', current: 'search', noindex: true, body: html`<div class="head"><h1>${q ? html`Results for "${q}"` : 'Search'}</h1><p>${num(total)} videos</p></div>${list.length ? grid(list, res) : html`<p>Nothing matches. Try a shorter word or <a href="/categories">browse categories</a>.</p>`}${pager(req, page, total)}` });
  });

  r.get('/v/:id/:slug?', (req, res) => {
    const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(Number(req.params.id) || 0);
    if (!v || v.status !== 'published') return missing(req, res, v?.status === 'removed' ? 410 : 404);
    if (req.params.slug !== v.slug) return res.redirect(301, `/v/${v.id}/${v.slug}`);
    if (res.locals.adult) views.set(v.id, (views.get(v.id) ?? 0) + 1);
    const cats = db.prepare("SELECT c.* FROM video_categories vc JOIN categories c ON c.id = vc.category_id WHERE vc.video_id = ? AND c.status = 'active' ORDER BY c.video_count").all(v.id);
    const related = cats.length ? db.prepare("SELECT v.* FROM video_categories vc JOIN videos v ON v.id = vc.video_id WHERE vc.category_id = ? AND v.status = 'published' AND v.id != ? ORDER BY (v.id < ?) DESC, abs(v.id - ?) LIMIT 18").all(cats[0].id, v.id, v.id, v.id)
      : db.prepare("SELECT * FROM videos v WHERE status = 'published' AND id != ? ORDER BY published_at DESC, id DESC LIMIT 18").all(v.id);
    const s = res.locals.s, open = res.locals.adult;
    const tags = v.tags.split(', ').filter(Boolean).slice(0, 15);
    layout(req, res, { title: v.title, description: `${v.title}${cats.length ? `. ${cats.map((c) => c.name).join(', ')}` : ''}.`, path: `/v/${v.id}/${v.slug}`, body: html`
<div class="watch"><article><div class="player">${open && html`<iframe src="${v.embed_url}" title="${v.title}" allow="fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe>`}</div>
<h1>${v.title}</h1><p class="meta">${v.duration && html`<span>${clock(v.duration)}</span>`}<span>${num(v.views)} views</span><a class="report" href="/report?v=${v.id}">Report this video</a></p>
<p class="chips">${cats.map((c) => html`<a href="/c/${c.slug}">${c.name}</a>`)}${tags.map((t) => html`<a class="tag" href="/search?q=${encodeURIComponent(t)}">${t}</a>`)}</p>
${open && s.ad_player && html`<div class="ad">${raw(s.ad_player)}</div>`}</article>${open && s.ad_side && html`<aside class="ad">${raw(s.ad_side)}</aside>`}</div>
${related.length > 0 && html`<h2>Related videos</h2>${grid(related, res)}`}` });
  });

  r.get('/report', (req, res) => {
    const v = db.prepare('SELECT id, title FROM videos WHERE id = ?').get(Number(req.query.v) || 0);
    layout(req, res, { title: 'Report content', noindex: true, gate: false, body: html`<div class="text"><h1>Report content</h1>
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
    if (hide && ['published', 'pending'].includes(v.status)) { db.prepare("UPDATE videos SET status = 'hidden', status_reason = 'report' WHERE id = ?").run(id); recount(db); }
    res.redirect(303, `/report?sent=${hide ? 2 : 1}`);
  });

  for (const [path, key, title] of [['/terms', 'page_terms', 'Terms'], ['/privacy', 'page_privacy', 'Privacy'], ['/records', 'page_records', 'Age and consent records']]) {
    r.get(path, (req, res) => layout(req, res, { title, path, gate: false, body: html`<div class="text"><h1>${title}</h1>${res.locals.s[key].split(/\n\s*\n/).map((p) => html`<p>${p}</p>`)}</div>` }));
  }

  r.get('/robots.txt', (req, res) => res.type('text').send(res.locals.s.public === '1' ? `User-agent: *\nDisallow: /admin\nDisallow: /search\nDisallow: /report\n${site() ? `Sitemap: ${site()}/sitemap.xml\n` : ''}` : 'User-agent: *\nDisallow: /\n'));
  r.get('/sitemap.xml', (req, res) => {
    const n = db.prepare("SELECT coalesce(max(id), 0) n FROM videos WHERE status = 'published'").get().n;
    const parts = ['categories', ...Array.from({ length: Math.ceil(n / 20000) }, (_, i) => i)];
    res.type('xml').send(`<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${parts.map((p) => `<sitemap><loc>${site()}/sitemap-${p}.xml</loc></sitemap>`).join('')}</sitemapindex>`);
  });
  r.get('/sitemap-:part.xml', (req, res) => {
    const p = req.params.part;
    const urls = p === 'categories' ? ['/', '/categories', ...db.prepare("SELECT slug FROM categories WHERE status = 'active' AND video_count > 0").all().map((c) => `/c/${c.slug}`)]
      : db.prepare("SELECT id, slug FROM videos WHERE status = 'published' AND id > ? AND id <= ?").all((Number(p) || 0) * 20000, ((Number(p) || 0) + 1) * 20000).map((v) => `/v/${v.id}/${v.slug}`);
    res.type('xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${site()}${u}</loc></url>`).join('')}</urlset>`);
  });
  r.use((req, res) => missing(req, res));
  return r;
}
