import { Router } from 'express';
import { html } from './html.js';
import { getSettings, setSetting, setCategoryStatus, recount, now } from './db.js';
import { cookies, limiter } from './auth.js';
import { previewFeed, sourceKey, registerCategories } from './importer.js';
import { FIELDS } from './parse.js';
import { DESCRIPTIONS } from './descriptions.js';
import { hardMatch } from './rules.js';
import { verifyCode } from './seo.js';
import { REASONS, clock, clientIp, country } from './public.js';

const STATUS = { published: 'Opublikowane', pending: 'Do akceptacji', hidden: 'Ukryte', removed: 'Usunięte' };
const REASON_PL = { consent: 'Brak zgody osoby w filmie', minor: 'Możliwa niepełnoletność', illegal: 'Przemoc, ukryta kamera, treść nielegalna', copyright: 'Prawa autorskie', broken: 'Film nie działa' };
const WHY = { category: 'zablokowana kategoria', report: 'zgłoszenie', rules: 'zasady treści', feed: 'usunięty u dostawcy', admin: 'decyzja admina' };
const INTERVALS = [[15, 'co 15 minut'], [60, 'co godzinę'], [180, 'co 3 godziny'], [360, 'co 6 godzin'], [1440, 'raz dziennie']];
const when = (t) => (t ? new Date(t * 1000).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short', timeZone: process.env.TZ || 'Atlantic/Reykjavik' }) : '-');
const n = (x) => Number(x ?? 0).toLocaleString('pl-PL');

export function adminRoutes(db, { auth, tick = () => {}, fetchText }) {
  const r = Router();
  const canLogin = limiter(10, 15 * 60000);
  const sel = (v, l, c) => (String(v) === String(c) ? html`<option value="${v}" selected>${l}</option>` : html`<option value="${v}">${l}</option>`);
  const csrf = (res) => html`<input type="hidden" name="csrf" value="${res.locals.csrf}">`;
  const btn = (res, action, label, cls = '', confirm = '', fields = {}) => html`<form method="post" action="${action}" data-confirm="${confirm}">${csrf(res)}${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button class="${cls}">${label}</button></form>`;
  const go = (res, path, msg, err = false) => res.redirect(303, `${path}${path.includes('?') ? '&' : '?'}${err ? 'err' : 'ok'}=${encodeURIComponent(msg)}`);

  const page = (req, res, title, body) => {
    const pending = db.prepare("SELECT count(*) n FROM videos WHERE status = 'pending'").get().n;
    const reports = db.prepare("SELECT count(*) n FROM reports WHERE status = 'open'").get().n;
    const nav = [['/admin', 'Pulpit'], ['/admin/feeds', 'Feedy'], ['/admin/videos', 'Filmy', pending], ['/admin/descriptions', 'Opisy'], ['/admin/categories', 'Kategorie'], ['/admin/reports', 'Zgłoszenia', reports], ['/admin/settings', 'Ustawienia']];
    const here = `/admin${req.path === '/' ? '' : `/${req.path.split('/')[1]}`}`;
    res.send(String(html`<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} - panel</title>
<link rel="icon" href="/static/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/static/admin.css"><script src="/static/admin.js" defer></script></head><body>
<header><a class="logo" href="/admin">${getSettings(db).site_name}</a><nav>${nav.map(([href, label, count]) => html`<a href="${href}" class="${href === here ? 'on' : ''}">${label}${count > 0 && html` <b>${n(count)}</b>`}</a>`)}</nav><a href="/" target="_blank" rel="noopener">Zobacz stronę</a>${btn(res, '/admin/logout', 'Wyloguj', 'link')}</header>
<main><h1>${title}</h1>${req.query.ok && html`<p class="note ok" role="status">${req.query.ok}</p>`}${req.query.err && html`<p class="note err" role="alert">${req.query.err}</p>`}${body}</main></body></html>`));
  };

  r.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': "default-src 'self'; img-src https: data: 'self'; frame-src https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'", 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    next();
  });
  r.get('/login', (req, res) => res.send(String(html`<!doctype html><html lang="pl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Logowanie</title><link rel="stylesheet" href="/static/admin.css"><body class="login"><form method="post" action="/admin/login"><h1>Panel admina</h1>${req.query.err && html`<p class="note err">${req.query.err}</p>`}<label>Hasło<input type="password" name="password" required autofocus autocomplete="current-password"></label><button class="main">Zaloguj</button></form></body></html>`)));
  r.post('/login', (req, res) => {
    if (!canLogin(clientIp(req))) return go(res, '/admin/login', 'Za dużo prób. Spróbuj za 15 minut.', true);
    if (!auth.check(String(req.body.password ?? ''))) return go(res, '/admin/login', 'Nieprawidłowe hasło.', true);
    res.cookie('admin', auth.issue(), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 7 * 86400000 });
    res.redirect(303, '/admin');
  });
  r.use((req, res, next) => {
    const token = cookies(req).admin;
    if (!auth.valid(token)) return res.redirect(303, '/admin/login');
    res.locals.csrf = auth.csrf(token);
    if (req.method === 'POST' && !auth.checkCsrf(token, req.body.csrf)) return res.status(403).send('Sesja wygasła. Wróć i odśwież stronę.');
    next();
  });
  r.post('/logout', (req, res) => { res.clearCookie('admin'); res.redirect(303, '/admin/login'); });

  const runsTable = (runs) => html`<div class="scroll"><table><thead><tr><th>Kiedy</th><th>Feed</th><th>Wynik</th><th class="r">W feedzie</th><th class="r">Nowe</th><th class="r">Już były</th><th class="r">Odrzucone</th><th class="r">Usunięte</th><th class="r">Błędne</th></tr></thead><tbody>${runs.map((x) => html`<tr><td>${when(x.started_at)}</td><td>${x.name}</td><td><span class="dot ${x.status}"></span>${{ ok: 'OK', error: 'Błąd', running: 'Trwa' }[x.status]}${x.message && html`<br><small>${x.message}</small>`}</td><td class="r">${n(x.total)}</td><td class="r">${n(x.added)}</td><td class="r">${n(x.duplicates)}</td><td class="r">${n(x.rejected)}</td><td class="r">${n(x.removed)}</td><td class="r">${n(x.invalid)}</td></tr>`)}</tbody></table></div>`;

  r.get('/', (req, res) => {
    const s = getSettings(db);
    const c = Object.fromEntries(db.prepare('SELECT status, count(*) n FROM videos GROUP BY status').all().map((x) => [x.status, x.n]));
    const runs = db.prepare('SELECT r.*, f.name FROM runs r JOIN feeds f ON f.id = r.feed_id ORDER BY r.id DESC LIMIT 12').all();
    const feeds = db.prepare('SELECT * FROM feeds').all();
    const unfinished = ['page_terms', 'page_privacy', 'page_records'].some((k) => s[k].includes('[UZUPEŁNIJ'));
    const uncovered = feeds.some((f) => f.kind === 'active' && !feeds.some((d) => d.kind === 'deleted' && d.enabled && d.source_key === f.source_key));
    const todo = [
      !feeds.length && html`<a href="/admin/feeds">Dodaj pierwszy feed</a>`,
      uncovered && html`<a href="/admin/feeds">Dodaj feed usuniętych</a> (Video status: Deleted), żeby filmy skasowane u dostawcy znikały też u Ciebie`,
      unfinished && html`<a href="/admin/settings#pages">Uzupełnij regulamin, prywatność i dokumentację</a>`,
      !s.contact_email && html`<a href="/admin/settings">Podaj e-mail do zgłoszeń</a>`,
      !process.env.SITE_URL && 'Ustaw SITE_URL w pliku .env, żeby działała mapa strony',
      !country(req).length && 'Nie rozpoznaję kraju Twojego adresu IP. Jeśli działasz przez Cloudflare, ustaw CLOUDFLARE=1 w .env. Bez tego blokada krajów może nie działać',
    ].filter(Boolean);
    page(req, res, 'Pulpit', html`<section class="state ${s.public === '1' ? 'live' : ''}"><div><h2>${s.public === '1' ? 'Portal jest publiczny' : 'Portal jest w wersji roboczej'}</h2><p>${s.public === '1' ? 'Widzą go wszyscy spoza zablokowanych krajów.' : 'Widzisz go tylko Ty, po zalogowaniu.'}</p></div>${btn(res, '/admin/public', s.public === '1' ? 'Wyłącz stronę' : 'Opublikuj portal', s.public === '1' ? '' : 'main', s.public === '1' ? 'Wyłączyć stronę dla odwiedzających?' : 'Opublikować portal dla wszystkich?', { on: s.public === '1' ? '0' : '1' })}</section>
${todo.length > 0 && html`<section><h2>Do zrobienia</h2><ul class="todo">${todo.map((t) => html`<li>${t}</li>`)}</ul></section>`}
<dl class="stats">${Object.entries(STATUS).map(([k, l]) => html`<div><dt><a href="/admin/videos?status=${k}">${l}</a></dt><dd>${n(c[k])}</dd></div>`)}</dl>
<section><h2>Ostatnie importy</h2>${runs.length ? runsTable(runs) : html`<p>Jeszcze nic nie pobrano.</p>`}</section>`);
  });
  r.post('/public', (req, res) => { setSetting(db, 'public', req.body.on === '1' ? '1' : '0'); go(res, '/admin', req.body.on === '1' ? 'Portal jest publiczny.' : 'Strona wyłączona.'); });

  /* Feedy */
  r.get('/feeds', (req, res) => {
    const feeds = db.prepare(`SELECT f.*, r.status run_status, r.started_at, r.message, r.added,
      (SELECT count(*) FROM videos v WHERE v.feed_id = f.id AND v.status = 'published') live, (SELECT count(*) FROM videos v WHERE v.feed_id = f.id AND v.status = 'pending') pending
      FROM feeds f LEFT JOIN runs r ON r.id = (SELECT max(id) FROM runs WHERE feed_id = f.id) ORDER BY f.id`).all();
    page(req, res, 'Feedy', html`<section class="panel"><h2>Dodaj feedy</h2><form method="post" action="/admin/feeds" class="form">${csrf(res)}
<label>Linki do feedów, jeden w wierszu<textarea name="urls" rows="4" required placeholder="https://hclips.com/admin/feeds/embed/?categories=..."></textarea></label>
<div class="row"><label>Rodzaj<select name="kind">${sel('active', 'Filmy do dodania')}${sel('deleted', 'Lista usuniętych filmów')}</select></label>
<label>Pobieraj<select name="interval_min">${INTERVALS.map(([v, l]) => sel(v, l, 60))}</select></label>
<label>Nowe filmy<select name="publish_mode">${sel('pending', 'czekają na moją akceptację')}${sel('auto', 'publikuj od razu')}</select></label></div>
<p class="hint">Obsługuję CSV, JSON i XML. Kategorie tworzą się same, a w linkach z TubeCorporate sam uzupełniam kolumny. Żeby pobierać tylko nowości, wpisz w polu "ID greater than" liczbę, a potem zamień ją w linku na <code>{last_id}</code>.</p><button class="main">Dodaj i pobierz</button></form></section>
${feeds.length > 0 && html`<div class="scroll"><table><thead><tr><th>Feed</th><th>Ostatni import</th><th>Następny</th><th class="r">Na stronie</th><th class="r">Czeka</th><th></th></tr></thead><tbody>${feeds.map((f) => html`<tr class="${f.enabled ? '' : 'off'}"><td><a href="/admin/feeds/${f.id}">${f.name}</a><br><small>${f.kind === 'deleted' ? 'Lista usuniętych' : 'Filmy'}, ${INTERVALS.find(([v]) => v === f.interval_min)?.[1] ?? `co ${f.interval_min} min`}</small></td>
<td>${f.run_status ? html`<span class="dot ${f.run_status}"></span>${f.run_status === 'running' ? 'Trwa' : when(f.started_at)}${f.message && html`<br><small>${f.message}</small>`}` : 'Czeka w kolejce'}</td><td>${f.enabled ? (f.next_run_at <= now() ? 'za chwilę' : when(f.next_run_at)) : 'wyłączony'}</td><td class="r">${n(f.live)}</td><td class="r">${f.pending ? html`<a href="/admin/videos?status=pending&feed=${f.id}">${n(f.pending)}</a>` : 0}</td>
<td class="actions">${btn(res, `/admin/feeds/${f.id}/run`, 'Pobierz teraz')}${btn(res, `/admin/feeds/${f.id}/toggle`, f.enabled ? 'Wyłącz' : 'Włącz')}</td></tr>`)}</tbody></table></div>`}`);
  });
  r.post('/feeds', (req, res) => {
    const urls = [...new Set(String(req.body.urls ?? '').split(/\r?\n/).map((u) => u.trim()).filter(Boolean))].slice(0, 50);
    const kind = req.body.kind === 'deleted' ? 'deleted' : 'active';
    let added = 0; const bad = [];
    for (const url of urls) {
      let key;
      try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw 0; key = sourceKey(url); } catch { bad.push(url.slice(0, 60)); continue; }
      if (db.prepare('SELECT 1 FROM feeds WHERE url = ? AND kind = ?').get(url, kind)) { bad.push(`${key} (ten link już jest)`); continue; }
      const count = db.prepare('SELECT count(*) n FROM feeds WHERE source_key = ? AND kind = ?').get(key, kind).n;
      db.prepare('INSERT INTO feeds (name, url, kind, source_key, publish_mode, interval_min, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(`${key}${kind === 'deleted' ? ' - usunięte' : ''}${count ? ` ${count + 1}` : ''}`, url, kind, key, req.body.publish_mode === 'auto' ? 'auto' : 'pending', INTERVALS.some(([v]) => v === Number(req.body.interval_min)) ? Number(req.body.interval_min) : 60, now());
      if (kind === 'active') registerCategories(db, url);
      added++;
    }
    tick();
    if (bad.length) return go(res, '/admin/feeds', `Dodano: ${added}. Pominięto: ${bad.join(', ')}`, true);
    go(res, '/admin/feeds', `Dodano feedów: ${added}. Pobieranie rusza w ciągu kilku sekund, odśwież stronę za chwilę.`);
  });
  r.param('feed', (req, res, next, id) => { req.feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(Number(id) || 0); req.feed ? next() : go(res, '/admin/feeds', 'Nie ma takiego feedu.', true); });
  r.get('/feeds/:feed', async (req, res) => {
    const f = req.feed, map = f.mapping ? JSON.parse(f.mapping) : null;
    let prev = null, error = null;
    if (req.query.preview) { try { prev = await previewFeed(db, f, fetchText); } catch (e) { error = e.cause?.code ? `Nie udało się połączyć (${e.cause.code}).` : e.message; } }
    const m = map ?? prev?.detected ?? {};
    const cols = prev?.columns ?? Array.from({ length: Math.max(12, ...Object.values(m).map((x) => x + 1)) }, (_, i) => `Kolumna ${i + 1}`);
    page(req, res, f.name, html`<p><a href="/admin/feeds">Wszystkie feedy</a></p>${error && html`<p class="note err">${error}</p>`}
<form method="post" action="/admin/feeds/${f.id}" class="form panel">${csrf(res)}<label>Nazwa<input name="name" value="${f.name}" required maxlength="100"></label><label>Link<textarea name="url" rows="4" required>${f.url}</textarea></label>
<div class="row"><label>Rodzaj<select name="kind">${sel('active', 'Filmy do dodania', f.kind)}${sel('deleted', 'Lista usuniętych filmów', f.kind)}</select></label><label>Pobieraj<select name="interval_min">${INTERVALS.map(([v, l]) => sel(v, l, f.interval_min))}</select></label><label>Nowe filmy<select name="publish_mode">${sel('pending', 'czekają na moją akceptację', f.publish_mode)}${sel('auto', 'publikuj od razu', f.publish_mode)}</select></label>
<label>Format<select name="format">${[['auto', 'rozpoznaj sam'], ['csv', 'CSV'], ['json', 'JSON'], ['xml', 'XML']].map(([v, l]) => sel(v, l, f.format))}</select></label><label>Separator CSV<select name="separator">${[['auto', 'rozpoznaj sam'], ['|', '|'], [';', ';'], [',', ','], ['tab', 'tabulator']].map(([v, l]) => sel(v, l, f.separator))}</select></label></div>
<label>Domeny playera<input name="embed_hosts" value="${f.embed_hosts}" placeholder="uzupełni się po pierwszym imporcie"></label><p class="hint">Filmy z playerem z innej domeny są odrzucane.</p>
<h2>Kolumny feedu</h2><p class="hint">${map ? 'Zapisane przypisanie kolumn.' : 'Rozpoznam je przy pierwszym imporcie.'} <a href="/admin/feeds/${f.id}?preview=1">Pobierz podgląd feedu</a></p>
<div class="row">${Object.entries(FIELDS).map(([k, l]) => html`<label>${l}<select name="map_${k}">${sel('', '- brak -', m[k] ?? '')}${cols.map((c, i) => sel(i, c, m[k]))}</select></label>`)}</div><label class="check"><input type="checkbox" name="auto_map" value="1"> Rozpoznaj kolumny od nowa przy następnym imporcie</label><button class="main">Zapisz</button></form>
${prev && html`<section><h2>Podgląd</h2><p>Format ${prev.format.toUpperCase()}, wierszy: ${n(prev.total)}</p><div class="scroll"><table class="sample"><thead><tr>${prev.columns.map((c) => html`<th>${c}</th>`)}</tr></thead><tbody>${prev.rows.map((row) => html`<tr>${prev.columns.map((_, i) => html`<td>${String(row[i] ?? '').slice(0, 140)}</td>`)}</tr>`)}</tbody></table></div></section>`}
<section class="panel danger"><h2>Usuń feed</h2><div class="actions">${btn(res, `/admin/feeds/${f.id}/delete`, 'Usuń feed, zostaw filmy', '', 'Usunąć feed? Filmy zostaną na stronie.')}${btn(res, `/admin/feeds/${f.id}/delete`, 'Usuń feed i jego filmy', 'red', 'Usunąć feed razem z filmami? Tego nie da się cofnąć.', { videos: 1 })}</div></section>`);
  });
  r.post('/feeds/:feed', (req, res) => {
    const b = req.body, f = req.feed;
    let key; try { key = sourceKey(b.url.trim()); } catch { return go(res, `/admin/feeds/${f.id}`, 'Nieprawidłowy link.', true); }
    const map = {};
    for (const k of Object.keys(FIELDS)) if (/^\d+$/.test(b[`map_${k}`] ?? '')) map[k] = Number(b[`map_${k}`]);
    const keep = !b.auto_map && Object.keys(map).length > 0;
    const pick = (v, list, d) => (list.includes(v) ? v : d);
    db.prepare('UPDATE feeds SET name=?, url=?, source_key=?, kind=?, interval_min=?, publish_mode=?, format=?, separator=?, embed_hosts=?, mapping=?, last_id=?, next_run_at=0 WHERE id=?').run(
      String(b.name).slice(0, 100), b.url.trim(), key, pick(b.kind, ['active', 'deleted'], f.kind), pick(Number(b.interval_min), INTERVALS.map(([v]) => v), 60), pick(b.publish_mode, ['auto', 'pending'], 'pending'),
      pick(b.format, ['auto', 'csv', 'json', 'xml'], 'auto'), pick(b.separator, ['auto', '|', ';', ',', 'tab'], 'auto'), String(b.embed_hosts ?? '').toLowerCase().trim(), keep ? JSON.stringify(map) : null, b.url.trim() === f.url ? f.last_id : 0, f.id);
    if (b.kind !== 'deleted') registerCategories(db, b.url.trim());
    tick(); go(res, `/admin/feeds/${f.id}`, 'Zapisano. Feed pobierze się za chwilę.');
  });
  r.post('/feeds/:feed/run', (req, res) => { db.prepare('UPDATE feeds SET next_run_at = 0, enabled = 1 WHERE id = ?').run(req.feed.id); tick(); go(res, '/admin/feeds', `${req.feed.name}: pobieranie rusza za chwilę.`); });
  r.post('/feeds/:feed/toggle', (req, res) => { db.prepare('UPDATE feeds SET enabled = 1 - enabled WHERE id = ?').run(req.feed.id); go(res, '/admin/feeds', req.feed.enabled ? 'Feed wyłączony.' : 'Feed włączony.'); });
  r.post('/feeds/:feed/delete', (req, res) => {
    db.transaction(() => {
      if (req.body.videos) { db.prepare('DELETE FROM video_categories WHERE video_id IN (SELECT id FROM videos WHERE feed_id = ?)').run(req.feed.id); db.prepare("DELETE FROM videos WHERE feed_id = ? AND status != 'removed' AND coalesce(status_reason, '') != 'report'").run(req.feed.id); }
      db.prepare('DELETE FROM runs WHERE feed_id = ?').run(req.feed.id); db.prepare('DELETE FROM feeds WHERE id = ?').run(req.feed.id); recount(db);
    })();
    go(res, '/admin/feeds', 'Feed usunięty.');
  });

  /* Filmy */
  const videoFilter = (q) => {
    const where = [], args = [];
    const status = Object.hasOwn(STATUS, String(q.status)) ? q.status : 'pending';
    where.push('v.status = ?'); args.push(status);
    if (Number(q.feed)) { where.push('v.feed_id = ?'); args.push(Number(q.feed)); }
    if (q.q) { where.push("v.title LIKE ? ESCAPE '\\'"); args.push(`%${String(q.q).replace(/[\\%_]/g, '\\$&')}%`); }
    return { status, sql: where.join(' AND '), args };
  };
  r.get('/videos', (req, res) => {
    const f = videoFilter(req.query), p = Math.max(1, Number(req.query.page) || 1);
    const total = db.prepare(`SELECT count(*) n FROM videos v WHERE ${f.sql}`).get(...f.args).n;
    const list = db.prepare(`SELECT v.*, (SELECT group_concat(c.name, ', ') FROM video_categories vc JOIN categories c ON c.id = vc.category_id WHERE vc.video_id = v.id) cats FROM videos v WHERE ${f.sql} ORDER BY v.id DESC LIMIT 50 OFFSET ?`).all(...f.args, (p - 1) * 50);
    const feeds = db.prepare('SELECT id, name FROM feeds ORDER BY id').all();
    const qs = new URLSearchParams({ status: f.status, ...(req.query.feed && { feed: req.query.feed }), ...(req.query.q && { q: req.query.q }) }).toString();
    page(req, res, 'Filmy', html`<nav class="tabs">${Object.entries(STATUS).map(([k, l]) => html`<a href="/admin/videos?status=${k}" class="${k === f.status ? 'on' : ''}">${l}</a>`)}</nav>
<form class="filter"><input type="hidden" name="status" value="${f.status}"><input type="search" name="q" value="${req.query.q ?? ''}" placeholder="Szukaj w tytułach" aria-label="Szukaj w tytułach"><select name="feed" aria-label="Feed">${sel('', 'Wszystkie feedy', req.query.feed ?? '')}${feeds.map((x) => sel(x.id, x.name, req.query.feed))}</select><button>Filtruj</button></form>
${!list.length ? html`<p>Brak filmów w tym widoku.</p>` : html`<form method="post" action="/admin/videos" data-confirm="">${csrf(res)}<input type="hidden" name="back" value="${qs}">
<div class="bulk"><label class="check"><input type="checkbox" data-all> Zaznacz stronę</label>${f.status !== 'published' && f.status !== 'removed' && html`<button name="do" value="publish" class="main">Opublikuj zaznaczone</button>`}${f.status !== 'hidden' && f.status !== 'removed' && html`<button name="do" value="hide">Ukryj</button>`}${f.status !== 'removed' && html`<button name="do" value="remove" class="red" data-ask="Usunąć zaznaczone filmy na stałe? Nie wrócą przy następnym imporcie.">Usuń na stałe</button>`}${f.status === 'pending' && html`<button name="do" value="publish_all" data-ask="Opublikować wszystkie filmy z tego widoku (${n(total)})?">Opublikuj wszystkie (${n(total)})</button>`}</div>
<ul class="vids">${list.map((v) => html`<li><label><input type="checkbox" name="ids" value="${v.id}"><span class="t">${v.thumb_url && html`<img src="${v.thumb_url}" alt="" loading="lazy">`}<i>${clock(v.duration)}</i></span><b>${v.title}</b><small>${v.cats}</small></label><small><a href="${v.embed_url}" target="_blank" rel="noopener noreferrer">Obejrzyj</a> <a href="/admin/videos/${v.id}">Edytuj</a>${v.status_reason && html`, ${WHY[v.status_reason] ?? v.status_reason}`}</small></li>`)}</ul></form>
<p class="pages">${p > 1 && html`<a href="?${qs}&page=${p - 1}">Poprzednia</a>`} Strona ${p} z ${Math.ceil(total / 50)} ${p * 50 < total && html`<a href="?${qs}&page=${p + 1}">Następna</a>`}</p>`}`);
  });
  r.post('/videos', (req, res) => {
    const back = `/admin/videos?${String(req.body.back ?? '')}`, ids = [].concat(req.body.ids ?? []).map(Number).filter(Boolean);
    let count = 0;
    if (req.body.do === 'publish_all') {
      const f = videoFilter(Object.fromEntries(new URLSearchParams(String(req.body.back ?? ''))));
      if (f.status === 'pending') count = db.prepare(`UPDATE videos SET status = 'published', status_reason = NULL, published_at = ? WHERE id IN (SELECT v.id FROM videos v WHERE ${f.sql})`).run(now(), ...f.args).changes;
    } else {
      const sql = { publish: `UPDATE videos SET status = 'published', status_reason = NULL, published_at = coalesce(published_at, ${now()}) WHERE id = ? AND status IN ('pending', 'hidden') AND coalesce(status_reason, '') != 'rules' AND NOT EXISTS (SELECT 1 FROM video_categories vc JOIN categories c ON c.id = vc.category_id WHERE vc.video_id = videos.id AND c.status = 'blocked') AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.video_id = videos.id AND r.status = 'open' AND r.reason != 'broken')`,
        hide: "UPDATE videos SET status = 'hidden', status_reason = CASE WHEN status_reason = 'rules' THEN 'rules' ELSE 'admin' END WHERE id = ? AND status != 'removed'", remove: "UPDATE videos SET status = 'removed', status_reason = 'admin' WHERE id = ?" }[req.body.do];
      if (!ids.length || !sql) return go(res, back, 'Zaznacz najpierw filmy.', true);
      db.transaction(() => { for (const id of ids) count += db.prepare(sql).run(id).changes; })();
    }
    recount(db);
    const skipped = req.body.do === 'publish' && count < ids.length ? ` Pominięto ${ids.length - count}: zablokowana kategoria, zasady treści albo otwarte zgłoszenie.` : '';
    go(res, back, `Zmieniono filmów: ${n(count)}.${skipped}`);
  });

  const saveText = (id, title, description) => {
    const bad = hardMatch(title ?? '') || hardMatch(description);
    if (bad) return bad;
    if (title) db.prepare('UPDATE videos SET title = ? WHERE id = ? AND title != ?').run(title, id, title);
    db.prepare('UPDATE videos SET description = ? WHERE id = ?').run(description, id);
    return null;
  };
  r.get('/videos/:id', (req, res) => {
    const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(Number(req.params.id) || 0);
    if (!v) return go(res, '/admin/videos', 'Nie ma takiego filmu.', true);
    page(req, res, 'Edycja filmu', html`<form method="post" action="/admin/videos/${v.id}" class="form panel">${csrf(res)}<label>Tytuł<input name="title" value="${v.title}" maxlength="200" required></label><label>Opis po angielsku<textarea name="description" rows="5" maxlength="2000">${v.description}</textarea></label><p class="hint">Pojawi się pod playerem i w Google. Adres strony filmu się nie zmieni.</p><button class="main">Zapisz</button></form>${v.status === 'published' && html`<p><a href="/v/${v.id}/${v.slug}" target="_blank" rel="noopener">Zobacz na stronie</a></p>`}`);
  });
  r.post('/videos/:id', (req, res) => {
    const id = Number(req.params.id) || 0, bad = saveText(id, String(req.body.title ?? '').trim().slice(0, 200), String(req.body.description ?? '').trim().slice(0, 2000));
    go(res, `/admin/videos/${id}`, bad ? `Nie zapisano. Zasady treści nie dopuszczają: ${bad}.` : 'Zapisano.', Boolean(bad));
  });
  r.get('/descriptions', (req, res) => {
    const list = db.prepare("SELECT id, title, duration, views FROM videos WHERE status = 'published' ORDER BY views DESC, id DESC LIMIT 400").all();
    const has = db.prepare('SELECT description FROM videos WHERE id = ?'), cats = db.prepare("SELECT group_concat(c.name, ', ') g FROM video_categories x JOIN categories c ON c.id = x.category_id WHERE x.video_id = ?");
    const todo = list.filter((v) => !has.get(v.id).description).slice(0, 50);
    const done = db.prepare("SELECT count(*) n FROM videos WHERE description != ''").get().n;
    page(req, res, 'Opisy filmów', html`<p>Własny opis ma ${n(done)} filmów. Pozostałe mają automatyczny akapit z czasem, datą i kategoriami.</p>
<section class="panel"><h2>Najpopularniejsze bez opisu</h2><p class="hint">ID, tytuł, czas, wyświetlenia, kategorie. Kliknij w pole, zaznacz wszystko i skopiuj.</p><textarea rows="12" readonly aria-label="Lista filmów bez opisu">${todo.map((v) => `${v.id} | ${v.title} | ${clock(v.duration)} | ${v.views} | ${cats.get(v.id).g ?? ''}`).join('\n')}</textarea></section>
<section class="panel"><h2>Wklej gotowe opisy</h2><form method="post" action="/admin/descriptions" class="form">${csrf(res)}<label>Jeden film w wierszu: ID | opis<textarea name="rows" rows="12" required placeholder="12345 | Opis filmu po angielsku."></textarea></label><button class="main">Zapisz opisy</button></form></section>`);
  });
  r.post('/descriptions', (req, res) => {
    let ok = 0; const bad = [];
    const exists = db.prepare('SELECT 1 FROM videos WHERE id = ?');
    db.transaction(() => {
      for (const row of String(req.body.rows ?? '').split(/\r?\n/).filter((x) => x.trim())) {
        const m = /^\s*(\d+)\s*\|\s*(.+?)\s*$/.exec(row);
        if (!m || !exists.get(Number(m[1])) || saveText(Number(m[1]), null, m[2].slice(0, 2000))) bad.push(row.trim().slice(0, 12)); else ok++;
      }
    })();
    go(res, '/admin/descriptions', `Zapisano opisów: ${ok}.${bad.length ? ` Pominięto: ${bad.slice(0, 10).join(', ')}` : ''}`, bad.length > 0);
  });

  /* Kategorie */
  r.get('/categories', (req, res) => {
    const list = db.prepare("SELECT * FROM categories ORDER BY status = 'active', name COLLATE NOCASE").all();
    const row = (c) => html`<tr><td><form method="post" action="/admin/categories/${c.id}" class="inline">${csrf(res)}<input name="name" value="${c.name}" aria-label="Nazwa kategorii" maxlength="60"><textarea name="description" rows="1" maxlength="1000" aria-label="Opis kategorii" placeholder="${DESCRIPTIONS[c.slug] ?? 'Opis po angielsku. Pusty: tworzy się sam'}">${c.description}</textarea><button>Zapisz</button></form></td><td class="r">${n(c.video_count)}</td><td class="r">${n(c.rejected_count)}</td><td class="actions">${c.locked ? html`<small>zablokowana na stałe</small>` : c.status === 'blocked' ? btn(res, `/admin/categories/${c.id}`, 'Odblokuj', '', `Odblokować "${c.name}"? Potwierdzasz, że masz dokumenty na wiek i zgodę osób w tych nagraniach.`, { status: 'active' }) : btn(res, `/admin/categories/${c.id}`, 'Zablokuj', '', `Zablokować "${c.name}"? Jej filmy znikną ze strony.`, { status: 'blocked' })}</td></tr>`;
    const table = (rows) => html`<div class="scroll"><table><thead><tr><th>Nazwa</th><th class="r">Filmy na stronie</th><th class="r">Odrzucone przy imporcie</th><th></th></tr></thead><tbody>${rows.map(row)}</tbody></table></div>`;
    const blocked = list.filter((c) => c.status === 'blocked'), active = list.filter((c) => c.status === 'active');
    page(req, res, 'Kategorie', !list.length ? html`<p>Kategorie pojawią się po pierwszym imporcie.</p>` : html`<h2>Zablokowane (${blocked.length})</h2><p class="hint">Kategorie o podwyższonym ryzyku są blokowane na start. Odblokuj te, na które masz dokumenty. Filmy wrócą do akceptacji, a feedy pobiorą się od nowa.</p>${blocked.length > 0 && table(blocked)}<h2>Aktywne (${active.length})</h2>${table(active)}`);
  });
  r.post('/categories/:id', (req, res) => {
    const id = Number(req.params.id);
    if (req.body.status) { const ok = setCategoryStatus(db, id, req.body.status === 'active' ? 'active' : 'blocked'); tick(); return go(res, '/admin/categories', ok ? 'Zapisano.' : 'Tej kategorii nie można odblokować.', !ok); }
    const name = String(req.body.name ?? '').trim().slice(0, 60);
    if (name) db.prepare('UPDATE categories SET name = ?, description = ? WHERE id = ?').run(name, String(req.body.description ?? '').trim().slice(0, 1000), id);
    go(res, '/admin/categories', 'Zapisano.');
  });

  /* Zgłoszenia */
  r.get('/reports', (req, res) => {
    const list = db.prepare('SELECT r.*, v.title, v.status vstatus, v.embed_url FROM reports r LEFT JOIN videos v ON v.id = r.video_id ORDER BY r.status = \'open\' DESC, r.id DESC LIMIT 200').all();
    page(req, res, 'Zgłoszenia', !list.length ? html`<p>Nie ma zgłoszeń.</p>` : html`<div class="scroll"><table><thead><tr><th>Kiedy</th><th>Film</th><th>Powód</th><th></th></tr></thead><tbody>${list.map((x) => html`<tr class="${x.status === 'open' ? '' : 'off'}"><td>${when(x.created_at)}</td><td>${x.title ? html`<a href="${x.embed_url}" target="_blank" rel="noopener noreferrer">${x.title}</a><br><small>${STATUS[x.vstatus]}</small>` : html`<small>${x.url || 'nie podano'}</small>`}</td><td>${REASON_PL[x.reason] ?? REASONS[x.reason]}${x.details && html`<br><small>${x.details}</small>`}${x.email && html`<br><small><a href="mailto:${x.email}">${x.email}</a></small>`}</td><td class="actions">${x.status === 'open' ? html`${x.video_id && btn(res, `/admin/reports/${x.id}`, 'Usuń film', 'red', 'Usunąć film na stałe?', { do: 'remove' })}${btn(res, `/admin/reports/${x.id}`, x.video_id && x.reason !== 'broken' ? 'Niezasadne, przywróć' : 'Zamknij', '', x.video_id && x.reason !== 'broken' ? 'Przywrócić film na stronę?' : '', { do: 'close' })}` : 'zamknięte'}</td></tr>`)}</tbody></table></div>`);
  });
  r.post('/reports/:id', (req, res) => {
    const x = db.prepare('SELECT * FROM reports WHERE id = ?').get(Number(req.params.id) || 0);
    if (x) db.transaction(() => {
      if (req.body.do === 'remove') { db.prepare("UPDATE videos SET status = 'removed', status_reason = 'admin' WHERE id = ?").run(x.video_id); db.prepare("UPDATE reports SET status = 'closed' WHERE video_id = ?").run(x.video_id); }
      else {
        db.prepare("UPDATE reports SET status = 'closed' WHERE id = ?").run(x.id);
        db.prepare(`UPDATE videos SET status = CASE WHEN published_at IS NULL THEN 'pending' ELSE 'published' END, status_reason = NULL WHERE id = ? AND status = 'hidden' AND status_reason = 'report'
          AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.video_id = videos.id AND r.status = 'open' AND r.reason != 'broken')
          AND NOT EXISTS (SELECT 1 FROM video_categories vc JOIN categories c ON c.id = vc.category_id WHERE vc.video_id = videos.id AND c.status = 'blocked')`).run(x.video_id);
      }
      recount(db);
    })();
    go(res, '/admin/reports', 'Zapisano.');
  });

  /* Ustawienia */
  const TEXTS = ['site_name', 'tagline', 'contact_email', 'blocked_countries', 'min_duration', 'blocked_terms', 'google_verify', 'bing_verify', 'head_html', 'ad_top', 'ad_player', 'ad_side', 'page_terms', 'page_privacy', 'page_records'];
  r.get('/settings', (req, res) => {
    const s = getSettings(db);
    const inp = (k, l, hint, type = 'text') => html`<label>${l}<input type="${type}" name="${k}" value="${s[k]}"></label>${hint && html`<p class="hint">${hint}</p>`}`;
    const area = (k, l, rows, hint) => html`<label>${l}<textarea name="${k}" rows="${rows}">${s[k]}</textarea></label>${hint && html`<p class="hint">${hint}</p>`}`;
    page(req, res, 'Ustawienia', html`<form method="post" action="/admin/settings" class="form">${csrf(res)}
<section class="panel"><h2>Strona</h2>${inp('site_name', 'Nazwa')}${inp('tagline', 'Hasło')}${inp('contact_email', 'E-mail do zgłoszeń', '', 'email')}</section>
<section class="panel"><h2>Dostęp i filtry</h2>${inp('blocked_countries', 'Zablokowane kraje', 'Kody po przecinku, np. GB, FR. Przez Cloudflare działają też stany USA, np. US-TX. Domyślna lista to kraje, które wymagają weryfikacji wieku. Uzgodnij ją z prawnikiem.')}${inp('min_duration', 'Minimalna długość filmu w sekundach', '0 wyłącza filtr.', 'number')}${area('blocked_terms', 'Dodatkowe zakazane słowa', 3, 'Po przecinku lub w osobnych wierszach. Działają w tytule, tagach i kategoriach przy imporcie. Słowa o braku zgody, ukrytej kamerze i niepełnoletności są blokowane zawsze.')}</section>
<section class="panel"><h2>Wyszukiwarki</h2>${inp('google_verify', 'Kod Google Search Console', 'Wybierz tam metodę "Tag HTML" i wklej cały znacznik albo sam kod.')}${inp('bing_verify', 'Kod Bing Webmaster Tools')}</section>
<section class="panel"><h2>Reklamy</h2><p class="hint">Wklej kod z sieci reklamowej. Pojawi się dopiero po potwierdzeniu wieku.</p>${area('ad_top', 'Nad listą filmów', 3)}${area('ad_player', 'Pod playerem', 3)}${area('ad_side', 'Obok playera', 3)}${area('head_html', 'Kod w sekcji head (np. popunder, statystyki)', 3)}</section>
<section class="panel" id="pages"><h2>Strony prawne</h2>${area('page_terms', 'Terms', 8)}${area('page_privacy', 'Privacy', 8)}${area('page_records', 'Age and consent records', 6)}</section><button class="main">Zapisz ustawienia</button></form>`);
  });
  r.post('/settings', (req, res) => { db.transaction(() => { for (const k of TEXTS) if (typeof req.body[k] === 'string') setSetting(db, k, k.endsWith('_verify') ? verifyCode(req.body[k]) : req.body[k].replace(/\r\n/g, '\n').trim()); })(); go(res, '/admin/settings', 'Zapisano ustawienia.'); });
  return r;
}
