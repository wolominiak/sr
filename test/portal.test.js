import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setSetting, setCategoryStatus, enforceRules, now } from '../src/db.js';
import { parseFeed, detectMapping, toItem, embedUrl, seconds } from '../src/parse.js';
import { runFeed } from '../src/importer.js';
import { hardMatch } from '../src/rules.js';
import { isSearchBot, verifyCode } from '../src/seo.js';
import { createApp } from '../src/app.js';

const line = (id, title, cats, tags = 'one, two, three') => `${id}|${title}|${300 + (id % 90)}|https://cdn.example.com/${id}.jpg|<iframe src="https://play.example.com/embed/${id}/?c=23168" width="640" height="360"></iframe>|${cats}|${tags}`;
const CSV = [line(1001, 'First sample title', 'Outdoor,Couple'), line(1002, 'Second one, with comma', 'Couple'), line(1003, 'Third "quoted" title', 'Changing Room,Couple'), line(1004, 'Fourth title here', 'Celebrity'), line(1005, 'Hidden camera clip', 'Couple')].join('\n');
const addFeed = (db, x = {}) => { const f = { url: 'https://feeds.example.com/a', kind: 'active', publish_mode: 'auto', ...x }; return db.prepare("INSERT INTO feeds (name, url, kind, source_key, publish_mode, created_at) VALUES ('t', ?, ?, 'feeds.example.com', ?, ?)").run(f.url, f.kind, f.publish_mode, now()).lastInsertRowid; };
const count = (db, s) => db.prepare('SELECT count(*) n FROM videos WHERE status = ?').get(s).n;

test('CSV bez nagłówka: separator i kolumny rozpoznane same', () => {
  const p = parseFeed(CSV);
  assert.equal(p.separator, '|');
  const it = toItem(p.rows[1], detectMapping(p));
  assert.equal(it.external_id, '1002'); assert.equal(it.title, 'Second one, with comma');
  assert.equal(it.embed.href, 'https://play.example.com/embed/1002/?c=23168');
  assert.equal(it.thumb, 'https://cdn.example.com/1002.jpg'); assert.equal(it.duration, 312);
  assert.deepEqual(it.categories, ['Couple']); assert.deepEqual(it.tags, ['one', 'two', 'three']);
});
test('CSV z nagłówkiem i cudzysłowami', () => {
  const p = parseFeed('id,title,embed_code,categories,duration\n7,"A, b ""c""","<iframe src=""//p.example.com/embed/7""></iframe>","X;Y",10:05\n8,D,"<iframe src=\'https://p.example.com/embed/8\'></iframe>",X,1:00:00');
  const it = p.rows.map((r) => toItem(r, detectMapping(p)));
  assert.equal(it[0].title, 'A, b "c"'); assert.equal(it[0].embed.href, 'https://p.example.com/embed/7'); assert.deepEqual(it[0].categories, ['X', 'Y']);
  assert.equal(it[0].duration, 605); assert.equal(it[1].duration, 3600);
});
test('JSON i XML', () => {
  const j = parseFeed(JSON.stringify({ ok: 1, videos: [{ id: 5, title: 'J', embed_url: 'https://p.example.com/embed/5', categories: [{ name: 'Aa' }, { name: 'Bb' }] }] }));
  assert.deepEqual(toItem(j.rows[0], detectMapping(j)).categories, ['Aa', 'Bb']);
  const x = parseFeed('<?xml version="1.0"?><videos><video><id>9</id><title>X &amp; Y</title><embed>https://p.example.com/embed/9</embed><category>Aa</category><category>Cc</category></video></videos>');
  const it = toItem(x.rows[0], detectMapping(x));
  assert.equal(it.title, 'X & Y'); assert.deepEqual(it.categories, ['Aa', 'Cc']);
});
test('strona logowania zamiast feedu daje czytelny błąd', () => assert.throws(() => parseFeed('<!DOCTYPE html><html></html>'), /HTML/));
test('adresy playera i czas', () => {
  assert.equal(embedUrl('javascript:alert(1)'), null); assert.equal(embedUrl('http://a.example/e').href, 'https://a.example/e');
  assert.equal(seconds('12m 5s'), 725); assert.equal(seconds(''), null);
});
test('twarde zasady', () => {
  for (const t of ['Security cam', 'Upskirts Panchira', 'Hidden-Camera video', 'she is 17 years old', 'Voyeur', '16yo']) assert.ok(hardMatch(t), t);
  for (const t of ['Kidnap of hearts', '18 years old', 'A 45 year old couple', 'Minority report']) assert.equal(hardMatch(t), null, t);
});
test('import: kategorie, blokady, powtórka, usunięte', async () => {
  const db = openDb(':memory:'), id = addFeed(db);
  let r = await runFeed(db, id, async () => CSV);
  assert.equal(r.status, 'ok', r.message); assert.equal(r.added, 2); assert.equal(r.rejected, 3);
  const cats = Object.fromEntries(db.prepare('SELECT * FROM categories').all().map((c) => [c.slug, c]));
  assert.equal(cats.couple.video_count, 2); assert.equal(cats['changing-room'].locked, 1); assert.equal(cats.celebrity.status, 'blocked'); assert.equal(cats.celebrity.locked, 0);
  r = await runFeed(db, id, async () => CSV); assert.equal(r.added, 0); assert.equal(r.duplicates, 2);
  assert.equal(setCategoryStatus(db, cats['changing-room'].id, 'active'), false);
  setCategoryStatus(db, cats.celebrity.id, 'active');
  r = await runFeed(db, id, async () => CSV); assert.equal(r.added, 1);
  const del = addFeed(db, { kind: 'deleted', url: 'https://feeds.example.com/d' });
  r = await runFeed(db, del, async () => '1001\n2000'); assert.equal(r.removed, 1, r.message);
  r = await runFeed(db, id, async () => [CSV, line(2000, 'Known deleted', 'Couple')].join('\n')); assert.equal(r.added, 0);
  setCategoryStatus(db, cats.couple.id, 'blocked'); assert.equal(count(db, 'hidden'), 1);
  setCategoryStatus(db, cats.couple.id, 'active'); assert.equal(count(db, 'pending'), 1);
});
test('{last_id} i obca domena playera', async () => {
  const db = openDb(':memory:'), id = addFeed(db, { url: 'https://feeds.example.com/a?id_gt={last_id}' }), seen = [];
  await runFeed(db, id, async (u) => { seen.push(u); return CSV; });
  const r = await runFeed(db, id, async (u) => { seen.push(u); return [line(3001, 'Fresh title', 'Couple'), line(3002, 'Odd host title', 'Couple').replace('play.example.com', 'evil.example.net')].join('\n'); });
  assert.deepEqual(seen, ['https://feeds.example.com/a?id_gt=0', 'https://feeds.example.com/a?id_gt=1005']); assert.equal(r.added, 1); assert.equal(r.invalid, 1);
});
test('SEO: dane strukturalne, mapa wideo, opisy, warianty sortowania, weryfikacja', async (t) => {
  process.env.SITE_URL = 'https://s.example'; t.after(() => delete process.env.SITE_URL);
  const db = openDb(':memory:'), id = addFeed(db);
  await runFeed(db, id, async () => [line(1001, 'Tricky </script><b>title</b> & more', 'Couple,Outdoor'), line(1002, 'Plain title', 'Couple,Outdoor')].join('\n'));
  db.prepare("UPDATE videos SET title = 'Tricky </script> & more' WHERE external_id = '1001'").run();
  setSetting(db, 'public', '1'); setSetting(db, 'google_verify', verifyCode('<meta name="google-site-verification" content="abc-DEF_1" />'));
  const srv = createApp(db, { password: 'bardzo-dlugie-haslo' }).listen(0); t.after(() => srv.close());
  const get = async (p) => (await fetch(`http://127.0.0.1:${srv.address().port}${p}`)).text();
  const vid = db.prepare("SELECT * FROM videos WHERE external_id = '1001'").get();
  const page = await get(`/v/${vid.id}/${vid.slug}`);
  const ld = [...page.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.equal(ld[0]['@type'], 'VideoObject'); assert.equal(ld[0].name, 'Tricky </script> & more'); assert.equal(ld[0].duration, 'PT5M11S'); assert.equal(ld[1]['@type'], 'BreadcrumbList');
  assert.match(page, /google-site-verification" content="abc-DEF_1"/);
  const map = await get('/sitemap-0.xml'); assert.match(map, /<video:title>Tricky &lt;\/script&gt; &amp; more</); assert.match(map, /<video:family_friendly>no/);
  assert.match(await get('/sitemap.xml'), /sitemap-0\.xml/); assert.doesNotMatch(await get('/sitemap.xml'), /sitemap-1\.xml/);
  const cat = await get('/c/couple'); assert.match(cat, /Browse 2 Couple videos, typically around 5 minutes long/); assert.match(cat, /Related categories/); assert.doesNotMatch(cat, /content="noindex"/);
  db.prepare("UPDATE categories SET name = 'POV', slug = 'pov' WHERE slug = 'outdoor'").run();
  const pov = await get('/c/pov'); assert.match(pov, /<p class="intro">Filmed from the point of view.*2 POV videos, typically around 5 minutes long\.<\/p>/); assert.match(pov, /name="description" content="Filmed from[^"]{40,170}\."/);
  const sorted = await get('/c/couple?sort=popular'); assert.match(sorted, /content="noindex"/); assert.match(sorted, /rel="canonical" href="https:\/\/s\.example\/c\/couple"/);
});
test('robot Google jest potwierdzany przez DNS', async () => {
  const dns = { reverse: async (ip) => [ip === '66.249.66.1' ? 'crawl-66-249-66-1.googlebot.com' : 'fake.googlebot.com.evil.example'], lookup: async () => [{ address: '66.249.66.1' }] };
  assert.equal(await isSearchBot('Googlebot/2.1', '66.249.66.1', dns), true);
  assert.equal(await isSearchBot('Googlebot/2.1', '203.0.113.9', dns), false);
  assert.equal(await isSearchBot('Mozilla/5.0', '66.249.66.1', dns), false);
});
test('HTTP: wersja robocza, bramka wieku, zgłoszenie, panel', async (t) => {
  const db = openDb(':memory:'), id = addFeed(db); await runFeed(db, id, async () => CSV);
  const srv = createApp(db, { password: 'bardzo-dlugie-haslo' }).listen(0); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (p, cookie = '') => fetch(base + p, { headers: { cookie }, redirect: 'manual' });
  const post = (p, data, cookie = '') => fetch(base + p, { method: 'POST', headers: { cookie }, body: new URLSearchParams(data), redirect: 'manual' });
  assert.equal((await get('/')).status, 503);
  assert.equal((await get('/admin')).headers.get('location'), '/admin/login');
  setSetting(db, 'public', '1');
  let html = await (await get('/v/1/first-sample-title')).text();
  assert.match(html, /Adults only/); assert.doesNotMatch(html, /<iframe|cdn\.example/);
  html = await (await get('/v/1/first-sample-title', 'age=1')).text(); assert.match(html, /<iframe src="https:\/\/play\.example\.com\/embed\/1001/);
  for (const p of ['/', '/?sort=popular', '/?sort=constructor', '/c/couple', '/categories', '/search?q=first', '/search?q=%22*(', '/terms', '/privacy', '/records', '/sitemap.xml', '/sitemap-0.xml', '/sitemap-categories.xml', '/robots.txt', '/videos', '/videos?sort=long', '/gay', '/trans', '/search', '/favorites', '/favorites/list?ids=1,2,x']) assert.equal((await get(p, 'age=1')).status, 200, p);
  assert.deepEqual(await (await post('/vote', { id: '2', v: 'up' }, 'age=1')).json(), { likes: 1, dislikes: 0 });
  assert.deepEqual(await (await post('/vote', { id: '2', v: 'up' }, 'age=1')).json(), { likes: 1, dislikes: 0 });
  assert.equal((await post('/vote', { id: '2', v: 'up' })).status, 400); assert.equal((await get('/', 'age=1; seg=gay')).headers.get('location'), '/gay');
  assert.equal((await get('/c/celebrity', 'age=1')).status, 404);
  assert.equal((await post('/age', { next: '//evil.example' })).headers.get('location'), '/');
  assert.equal((await post('/report', { video_id: '1', reason: 'consent' })).headers.get('location'), '/report?sent=2');
  assert.equal((await get('/v/1/first-sample-title', 'age=1')).status, 404);
  const login = await post('/admin/login', { password: 'bardzo-dlugie-haslo' }); const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.match((await post('/admin/login', { password: 'zle' })).headers.get('location'), /err=/);
  assert.equal((await post('/admin/public', { on: '0' }, cookie)).status, 403);
  for (const p of ['/admin', '/admin/feeds', '/admin/feeds/1', '/admin/videos', '/admin/videos?status=published&q=%25', '/admin/categories', '/admin/reports', '/admin/settings']) assert.equal((await get(p, cookie)).status, 200, p);
  const csrf = /name="csrf" value="([^"]+)"/.exec(await (await get('/admin/reports', cookie)).text())[1];
  await post('/admin/videos', { csrf, do: 'publish', ids: '1' }, cookie); assert.equal(db.prepare('SELECT status FROM videos WHERE id = 1').get().status, 'hidden');
  await post('/admin/reports/1', { csrf, do: 'close' }, cookie); assert.equal(db.prepare('SELECT status FROM videos WHERE id = 1').get().status, 'published');
  await post('/admin/feeds', { csrf, urls: 'https://a.example/1\nhttps://b.example/2\nzly', kind: 'active', interval_min: '60' }, cookie); assert.equal(db.prepare('SELECT count(*) n FROM feeds').get().n, 3);
  process.env.CLOUDFLARE = '1'; t.after(() => delete process.env.CLOUDFLARE);
  const gb = (p) => fetch(base + p, { headers: { 'cf-ipcountry': 'GB' } });
  assert.equal((await gb('/')).status, 451); assert.equal((await gb('/report')).status, 200);
});
test('link TubeCorporate: pełne kolumny, bez zablokowanych kategorii, układ jak w prawdziwym feedzie', async () => {
  const db = openDb(':memory:'), cats = encodeURIComponent('AI Porn,Beach,Gay Public,Hidden Cam,Stickam,Couple');
  const id = addFeed(db, { url: `https://hclips.example/admin/feeds/embed/?categories=${cats}&feed_format=csv&limit=100&csv_separator=%7C&csv_columns=embed` });
  let asked;
  const r = await runFeed(db, id, async (u) => { asked = new URL(u).searchParams; return ['ID|Title|Categories|Tags|Duration|Main thumbnail|Embed code', ...[1, 2, 3].map((i) => `1072920${i}|Title ${i}|Beach,Couple${i === 3 ? ',Celebrity' : ''}||19${i}0|https://img.example/contents/240x180/${i}.jpg|<iframe width="640" height="360" src="https://play.example.com/embed/1072920${i}/" frameborder="0" allowfullscreen></iframe>`)].join('\n'); });
  assert.equal(asked.get('csv_columns'), 'id|title|categories|tags|duration|main_screenshot|embed'); assert.equal(asked.get('categories'), 'Beach,Couple');
  assert.equal(r.status, 'ok', r.message); assert.equal(r.added, 2); assert.equal(r.rejected, 1);
  const v = db.prepare('SELECT * FROM videos').get(); assert.equal(v.external_id, '10729201'); assert.equal(v.duration, 1910); assert.equal(v.thumb_url, 'https://img.example/contents/240x180/1.jpg');
  const state = Object.fromEntries(db.prepare('SELECT * FROM categories').all().map((c) => [c.slug, `${c.status}${c.locked}`]));
  assert.equal(state['hidden-cam'], 'blocked1'); assert.equal(state.stickam, 'blocked1'); assert.equal(state['gay-public'], 'blocked0'); assert.equal(state.beach, 'active0');
});
test('przy starcie zasady obejmują filmy i kategorie już zapisane w bazie', async () => {
  const db = openDb(':memory:'), id = addFeed(db); await runFeed(db, id, async () => CSV);
  db.prepare("INSERT INTO categories (name, slug, status) VALUES ('Voyeur', 'voyeur', 'active')").run();
  const cat = db.prepare("SELECT id FROM categories WHERE slug = 'voyeur'").get().id;
  db.prepare('INSERT INTO video_categories VALUES (?, 1)').run(cat);
  db.prepare("UPDATE videos SET title = 'Secretly recorded clip' WHERE id = 2").run();
  enforceRules(db);
  assert.equal(count(db, 'published'), 0); assert.equal(db.prepare('SELECT count(*) n FROM videos WHERE status_reason = ?').get('rules').n, 2);
  assert.equal(setCategoryStatus(db, cat, 'active'), false); assert.equal(count(db, 'pending'), 0);
});
