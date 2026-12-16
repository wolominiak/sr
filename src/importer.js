import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { now, getSettings, recount } from './db.js';
import { parseFeed, detectMapping, toItem } from './parse.js';
import { hardMatch, customMatch, defaultCategoryState, norm, slugify, segmentOf } from './rules.js';

const MAX_BYTES = 80 * 1024 * 1024;

function isPrivate(ip) {
  if (ip.startsWith('::ffff:')) return isPrivate(ip.slice(7));
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128);
  }
  return /^(::1?$|f[cd]|fe[89ab]|ff)/i.test(ip);
}

async function assertPublic(url) {
  if (!/^https?:$/.test(url.protocol)) throw new Error('Link feedu musi zaczynać się od http:// lub https://');
  if (process.env.ALLOW_PRIVATE_FEEDS === '1') return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((x) => x.address);
  if (ips.some(isPrivate)) throw new Error('Link feedu prowadzi do adresu w sieci wewnętrznej.');
}

export async function download(address) {
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url);
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(180000),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; FeedImporter/1.0)', accept: '*/*' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url); continue; }
    if (!res.ok) throw new Error(`Serwer feedu odpowiedział kodem ${res.status}.`);
    const chunks = []; let size = 0;
    for await (const c of res.body ?? []) {
      size += c.length;
      if (size > MAX_BYTES) throw new Error('Feed ma ponad 80 MB. Zmniejsz liczbę filmów w linku (Amount of urls).');
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Za dużo przekierowań w linku feedu.');
}

const KVS_COLUMNS = { active: 'id|title|categories|tags|duration|main_screenshot|embed|description', deleted: 'id' };

/** Linki /admin/feeds/ (TubeCorporate) same dostają potrzebne kolumny i tracą zablokowane kategorie. */
export function prepareUrl(db, feed) {
  const url = new URL(feedUrl(feed));
  const q = url.searchParams;
  if (!url.pathname.includes('/admin/feeds/') || q.get('feed_format') !== 'csv') return url.href;
  q.set('csv_columns', KVS_COLUMNS[feed.kind] ?? KVS_COLUMNS.active);
  if (!q.get('csv_separator')) q.set('csv_separator', '|');
  const names = (q.get('categories') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (feed.kind === 'active' && names.length) {
    const find = db.prepare('SELECT status FROM categories WHERE slug = ?');
    const allowed = names.filter((x) => !hardMatch(x) && (find.get(slugify(x)) ?? defaultCategoryState(x)).status === 'active');
    if (!allowed.length) throw new Error('Wszystkie kategorie z tego linku są zablokowane. Odblokuj je w zakładce Kategorie albo wybierz inne w feedzie.');
    q.set('categories', allowed.join(','));
  }
  return url.href;
}

export const feedUrl = (feed) => feed.url.replaceAll('{last_id}', String(feed.last_id)).replaceAll('%7Blast_id%7D', String(feed.last_id));

export const sourceKey = (url) => new URL(url).hostname.replace(/^www\./, '').toLowerCase();

/** Zablokowane kategorie z linku pokazujemy w panelu od razu, bo feed już ich nie przyśle. */
export function registerCategories(db, address) {
  const add = db.prepare('INSERT OR IGNORE INTO categories (name, slug, status, locked, segment) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const name of (new URL(address).searchParams.get('categories') ?? '').split(',').map((x) => x.trim()).filter((x) => x && x.length <= 40)) {
      const st = defaultCategoryState(name);
      if (st.status === 'blocked') add.run(name, slugify(name), st.status, st.locked, segmentOf(name));
    }
  })();
}

/** Pobiera próbkę do podglądu w panelu. Niczego nie zapisuje. */
export async function previewFeed(db, feed, fetchText = download) {
  const parsed = parseFeed(await fetchText(prepareUrl(db, { ...feed, last_id: 0 })), feed);
  const detected = detectMapping(parsed);
  return { ...parsed, total: parsed.rows.length, rows: parsed.rows.slice(0, 5), detected };
}

export async function runFeed(db, feedId, fetchText = download) {
  const feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(feedId);
  if (!feed) throw new Error('Nie ma takiego feedu.');
  const runId = db.prepare("INSERT INTO runs (feed_id, started_at, status) VALUES (?, ?, 'running')").run(feedId, now()).lastInsertRowid;
  const c = { total: 0, added: 0, duplicates: 0, rejected: 0, removed: 0, invalid: 0 };
  let status = 'ok', message = null;
  try {
    if (feed.kind === 'active') registerCategories(db, feed.url);
    const parsed = parseFeed(await fetchText(prepareUrl(db, feed)), feed);
    c.total = parsed.rows.length;
    if (!c.total) {
      message = feed.url.includes('{last_id}') || feed.kind === 'deleted' ? 'Brak nowych pozycji.' : 'Feed jest pusty.';
    } else {
      const mapping = feed.mapping ? JSON.parse(feed.mapping) : detectMapping(parsed);
      if (feed.mapping && mapping.description === undefined) {
        const i = parsed.columns.findIndex((x) => /^descr/i.test(x));
        if (i >= 0 && !Object.values(mapping).includes(i)) mapping.description = i;
      }
      message = feed.kind === 'deleted' ? importDeleted(db, feed, parsed.rows, mapping, c) : importActive(db, feed, parsed.rows, mapping, c);
      if (!feed.mapping) db.prepare('UPDATE feeds SET mapping = ? WHERE id = ?').run(JSON.stringify(mapping), feedId);
    }
  } catch (e) {
    status = 'error';
    message = e.name === 'TimeoutError' ? 'Serwer feedu nie odpowiedział w 3 minuty.' : e.cause?.code ? `Nie udało się połączyć z feedem (${e.cause.code}).` : e.message;
  }
  db.prepare(`UPDATE runs SET finished_at = ?, status = ?, total = ?, added = ?, duplicates = ?, rejected = ?, removed = ?,
    invalid = ?, message = ? WHERE id = ?`).run(now(), status, c.total, c.added, c.duplicates, c.rejected, c.removed, c.invalid, message, runId);
  db.prepare('UPDATE feeds SET next_run_at = ? WHERE id = ?').run(now() + feed.interval_min * 60, feedId);
  db.prepare('DELETE FROM runs WHERE feed_id = ? AND id NOT IN (SELECT id FROM runs WHERE feed_id = ? ORDER BY id DESC LIMIT 100)').run(feedId, feedId);
  return { status, message, ...c };
}

const inBatches = (db, rows, fn) => {
  for (let i = 0; i < rows.length; i += 500) db.transaction(() => rows.slice(i, i + 500).forEach(fn)).immediate();
};

function importActive(db, feed, rows, mapping, c) {
  if (mapping.embed === undefined || mapping.title === undefined) {
    throw new Error('Nie rozpoznałem kolumny z tytułem albo kodem embed. Otwórz feed w panelu i wskaż kolumny ręcznie.');
  }
  const settings = getSettings(db);
  const terms = settings.blocked_terms.split(/[\n,]/).map(norm).filter(Boolean);
  const minDuration = Number(settings.min_duration) || 0;
  const q = {
    seen: db.prepare('SELECT 1 FROM videos WHERE (source_key = ? AND external_id = ?) OR embed_url = ?'),
    thumb: db.prepare('UPDATE videos SET thumb_url = ? WHERE source_key = ? AND external_id = ? AND thumb_url IS NOT ?'),
    // Uzupełnia ucięty tytuł. Adres strony zostaje, żeby nie tracić pozycji w Google.
    short: db.prepare("SELECT id FROM videos WHERE source_key = ? AND external_id = ? AND length(title) < length(?) AND instr(lower(?), lower(rtrim(title, '. ')) ) = 1"),
    title: db.prepare('UPDATE videos SET title = ? WHERE id = ?'),
    hide: db.prepare("UPDATE videos SET status = 'hidden', status_reason = 'rules' WHERE id = ? AND status != 'removed'"),
    dead: db.prepare('SELECT 1 FROM tombstones WHERE source_key = ? AND external_id = ?'),
    cat: db.prepare('SELECT * FROM categories WHERE slug = ?'),
    addCat: db.prepare('INSERT INTO categories (name, slug, status, locked, segment) VALUES (?, ?, ?, ?, ?)'),
    catRejected: db.prepare('UPDATE categories SET rejected_count = rejected_count + 1 WHERE id = ?'),
    add: db.prepare(`INSERT INTO videos (source_key, external_id, feed_id, title, description, slug, embed_url, thumb_url, duration, tags, segment, status, created_at, published_at)
      VALUES (@source_key, @external_id, @feed_id, @title, @description, @slug, @embed_url, @thumb_url, @duration, @tags, @segment, @status, @at, @published_at)`),
    link: db.prepare('INSERT OR IGNORE INTO video_categories VALUES (?, ?)'),
  };
  const items = rows.map((r) => toItem(r, mapping));
  // Feed zwykle zaczyna się od najnowszych. Zapisujemy od najstarszych, żeby nowe były na górze strony.
  if (Number(items[0].external_id) > Number(items.at(-1).external_id)) items.reverse();

  // Player może pochodzić tylko z domen zapisanych przy feedzie. Przy pierwszym imporcie bierzemy dominującą.
  let hosts = feed.embed_hosts.split(/[\s,]+/).filter(Boolean);
  if (!hosts.length) {
    const tally = new Map();
    for (const it of items) if (it.embed) tally.set(it.embed.hostname, (tally.get(it.embed.hostname) ?? 0) + 1);
    const top = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!top) throw new Error('W feedzie nie ma prawidłowych adresów playera. Włącz "Use embed code" w ustawieniach feedu.');
    hosts = [top];
    db.prepare('UPDATE feeds SET embed_hosts = ? WHERE id = ?').run(top, feed.id);
  }

  let maxId = feed.last_id, wrongHost = 0;
  inBatches(db, items, (it) => {
    if (/^\d{1,15}$/.test(it.external_id)) maxId = Math.max(maxId, Number(it.external_id));
    if (!it.embed || !it.title || !it.external_id) { c.invalid++; return; }
    if (!hosts.includes(it.embed.hostname)) { c.invalid++; wrongHost++; return; }
    if (q.seen.get(feed.source_key, it.external_id, it.embed.href) || q.dead.get(feed.source_key, it.external_id)) {
      if (it.thumb) q.thumb.run(it.thumb, feed.source_key, it.external_id, it.thumb);
      const cut = q.short.get(feed.source_key, it.external_id, it.title, it.title);
      if (cut) { q.title.run(it.title, cut.id); if (hardMatch(it.title)) q.hide.run(cut.id); }
      c.duplicates++; return;
    }
    const cats = [];
    for (const name of it.categories) {
      const slug = slugify(name);
      let cat = q.cat.get(slug);
      if (!cat) {
        const st = defaultCategoryState(name);
        const label = name === name.toLowerCase() ? name.replace(/(^|\s)\p{L}/gu, (x) => x.toUpperCase()) : name;
        q.addCat.run(label, slug, st.status, st.locked, segmentOf(name));
        cat = q.cat.get(slug);
      }
      cats.push(cat);
    }
    const blocked = cats.filter((x) => x.status === 'blocked');
    const text = [it.title, it.description, ...it.tags, ...it.categories].join(' | ');
    if (blocked.length || hardMatch(it.title) || hardMatch(it.description) || [...it.tags, ...it.categories].some(hardMatch) || customMatch(text, terms)
      || (minDuration && it.duration && it.duration < minDuration)) {
      blocked.forEach((b) => q.catRejected.run(b.id));
      c.rejected++;
      return;
    }
    // Bez kategorii filtr prawie nic nie wie o filmie, więc decyzja należy do człowieka.
    const publish = feed.publish_mode === 'auto' && cats.length > 0;
    const id = q.add.run({
      source_key: feed.source_key, external_id: it.external_id, feed_id: feed.id, title: it.title, description: it.description, slug: slugify(it.title),
      embed_url: it.embed.href, thumb_url: it.thumb, duration: it.duration, tags: it.tags.join(', '), segment: segmentOf(it.categories),
      status: publish ? 'published' : 'pending', at: now(), published_at: publish ? now() : null,
    }).lastInsertRowid;
    cats.forEach((cat) => q.link.run(cat.id, id));
    c.added++;
  });
  db.prepare('UPDATE feeds SET last_id = ? WHERE id = ?').run(maxId, feed.id);
  recount(db);
  const notes = [];
  if (mapping.categories === undefined) notes.push('Feed nie ma kolumny z kategoriami, więc wszystkie filmy czekają na akceptację.');
  if (mapping.thumb === undefined) notes.push('Nie rozpoznałem kolumny z miniaturą. Wskaż ją w ustawieniach feedu.');
  if (wrongHost) notes.push(`${wrongHost} filmów ma player z innej domeny niż ${hosts.join(', ')}.`);
  return notes.join(' ') || null;
}

function importDeleted(db, feed, rows, mapping, c) {
  if (mapping.external_id === undefined && mapping.embed === undefined) {
    throw new Error('Nie rozpoznałem kolumny z ID filmu. Otwórz feed w panelu i wskaż ją ręcznie.');
  }
  const kill = db.prepare(`UPDATE videos SET status = 'removed', status_reason = 'feed'
    WHERE ((source_key = ? AND external_id = ?) OR embed_url = ?) AND status != 'removed'`);
  const bury = db.prepare('INSERT OR IGNORE INTO tombstones VALUES (?, ?)');
  inBatches(db, rows, (r) => {
    const it = toItem(r, mapping);
    if (!it.external_id) { c.invalid++; return; }
    c.removed += kill.run(feed.source_key, it.external_id, it.embed?.href ?? '').changes;
    bury.run(feed.source_key, it.external_id);
  });
  recount(db);
  return null;
}
