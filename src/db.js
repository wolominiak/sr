import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { hardMatch, segmentOf } from './rules.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS feeds (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'active',
  source_key TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'auto', separator TEXT NOT NULL DEFAULT 'auto',
  mapping TEXT, embed_hosts TEXT NOT NULL DEFAULT '',
  publish_mode TEXT NOT NULL DEFAULT 'pending',
  interval_min INTEGER NOT NULL DEFAULT 60, enabled INTEGER NOT NULL DEFAULT 1,
  last_id INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY, source_key TEXT NOT NULL, external_id TEXT NOT NULL, feed_id INTEGER,
  title TEXT NOT NULL, slug TEXT NOT NULL, embed_url TEXT NOT NULL UNIQUE, thumb_url TEXT,
  duration INTEGER, tags TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL, status_reason TEXT, views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, published_at INTEGER,
  UNIQUE (source_key, external_id)
);
CREATE INDEX IF NOT EXISTS v_new ON videos (status, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS v_pop ON videos (status, views DESC, id DESC);
CREATE INDEX IF NOT EXISTS v_long ON videos (status, duration DESC, id DESC);
CREATE INDEX IF NOT EXISTS v_feed ON videos (feed_id, status);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL, locked INTEGER NOT NULL DEFAULT 0,
  video_count INTEGER NOT NULL DEFAULT 0, rejected_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS video_categories (
  category_id INTEGER NOT NULL, video_id INTEGER NOT NULL, PRIMARY KEY (category_id, video_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS vc_video ON video_categories (video_id);
CREATE TABLE IF NOT EXISTS view_days (
  day INTEGER NOT NULL, video_id INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, video_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tombstones (
  source_key TEXT NOT NULL, external_id TEXT NOT NULL, PRIMARY KEY (source_key, external_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY, video_id INTEGER, url TEXT, reason TEXT NOT NULL, details TEXT, email TEXT,
  status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, feed_id INTEGER NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER,
  status TEXT NOT NULL, total INTEGER DEFAULT 0, added INTEGER DEFAULT 0, duplicates INTEGER DEFAULT 0,
  rejected INTEGER DEFAULT 0, removed INTEGER DEFAULT 0, invalid INTEGER DEFAULT 0, message TEXT
);
CREATE INDEX IF NOT EXISTS runs_feed ON runs (feed_id, id DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS videos_fts USING fts5 (title, tags, content='videos', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS v_ai AFTER INSERT ON videos BEGIN
  INSERT INTO videos_fts (rowid, title, tags) VALUES (new.id, new.title, new.tags); END;
CREATE TRIGGER IF NOT EXISTS v_au AFTER UPDATE OF title, tags ON videos BEGIN
  INSERT INTO videos_fts (videos_fts, rowid, title, tags) VALUES ('delete', old.id, old.title, old.tags);
  INSERT INTO videos_fts (rowid, title, tags) VALUES (new.id, new.title, new.tags); END;
CREATE TRIGGER IF NOT EXISTS v_ad AFTER DELETE ON videos BEGIN
  INSERT INTO videos_fts (videos_fts, rowid, title, tags) VALUES ('delete', old.id, old.title, old.tags); END;
`;

export const DEFAULTS = {
  site_name: process.env.SITE_NAME || 'SpyReels',
  tagline: 'Curated videos, updated every day',
  public: '0',
  blocked_countries: 'GB, FR, DE, IT',
  blocked_terms: '',
  contact_email: '',
  min_duration: '0',
  google_verify: '', bing_verify: '',
  ad_top: '', ad_player: '', ad_side: '', head_html: '',
  page_terms: 'You must be at least 18 years old, and of legal age where you live, to use this website.\n\nVideos are played from third-party players. This website does not store video files.\n\n[UZUPEŁNIJ: operator strony, adres, prawo właściwe]',
  page_privacy: 'This website uses one necessary cookie to remember your age confirmation. Reports you send are stored so that we can handle them.\n\nThird-party players and ads may set their own cookies.\n\n[UZUPEŁNIJ: administrator danych, kontakt, czas przechowywania, sieci reklamowe]',
  page_records: '[UZUPEŁNIJ: informacja o dokumentacji wieku i zgody osób w nagraniach oraz kto ją przechowuje - zgodnie z dokumentami od dostawcy]',
};

export const now = () => Math.floor(Date.now() / 1000);

function migrate(db) {
  db.transaction(() => {
    const has = (t, c) => db.pragma(`table_info(${t})`).some((x) => x.name === c);
    const fresh = !has('videos', 'segment');
    for (const [t, c, type] of [['videos', 'segment', "TEXT NOT NULL DEFAULT 'straight'"], ['videos', 'likes', 'INTEGER NOT NULL DEFAULT 0'],
      ['videos', 'dislikes', 'INTEGER NOT NULL DEFAULT 0'], ['categories', 'segment', "TEXT NOT NULL DEFAULT 'straight'"], ['videos', 'description', "TEXT NOT NULL DEFAULT ''"], ['categories', 'description', "TEXT NOT NULL DEFAULT ''"]]) {
      if (!has(t, c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS vs_new ON videos (segment, status, published_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS vs_pop ON videos (segment, status, views DESC, id DESC);
      CREATE INDEX IF NOT EXISTS vs_long ON videos (segment, status, duration DESC, id DESC);`);
    if (!fresh) return;
    const set = db.prepare('UPDATE categories SET segment = ? WHERE id = ?');
    for (const c of db.prepare('SELECT id, name FROM categories').all()) set.run(segmentOf(c.name), c.id);
    for (const seg of ['gay', 'trans']) {
      db.prepare('UPDATE videos SET segment = ? WHERE id IN (SELECT vc.video_id FROM video_categories vc JOIN categories c ON c.id = vc.category_id WHERE c.segment = ?)').run(seg, seg);
    }
  }).immediate();
}

/** Przy starcie: twarde zasady obejmują też to, co jest już w bazie. */
export function enforceRules(db) {
  const lock = db.prepare("UPDATE categories SET status = 'blocked', locked = 1 WHERE id = ?");
  const hideCat = db.prepare(`UPDATE videos SET status = 'hidden', status_reason = 'rules'
    WHERE status != 'removed' AND coalesce(status_reason, '') != 'rules' AND id IN (SELECT video_id FROM video_categories WHERE category_id = ?)`);
  const hide = db.prepare("UPDATE videos SET status = 'hidden', status_reason = 'rules' WHERE id = ?");
  const next = db.prepare("SELECT id, title, tags, description, status FROM videos WHERE id > ? ORDER BY id LIMIT 20000");
  let n = 0;
  db.transaction(() => {
    for (const c of db.prepare('SELECT * FROM categories').all()) {
      if (hardMatch(c.name) || hardMatch(c.slug)) { if (!c.locked || c.status !== 'blocked') lock.run(c.id); n += hideCat.run(c.id).changes; }
    }
  }).immediate();
  // Porcjami, żeby duża baza mieściła się w pamięci małego serwera.
  for (let last = 0, rows; (rows = next.all(last)).length; last = rows.at(-1).id) {
    const bad = rows.filter((v) => (v.status === 'published' || v.status === 'pending') && (hardMatch(v.title) || (v.description && hardMatch(v.description)) || v.tags.split(', ').some(hardMatch)));
    if (bad.length) db.transaction(() => { for (const v of bad) n += hide.run(v.id).changes; }).immediate();
  }
  if (n) recount(db);
  return n;
}

export function openDb(path = process.env.DB_PATH || './data/portal.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 10000');
  db.exec(SCHEMA);
  migrate(db);
  db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)').run('secret', randomBytes(32).toString('hex'));
  return db;
}

export function getSettings(db) {
  const s = { ...DEFAULTS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) s[r.key] = r.value;
  return s;
}
export const setSetting = (db, key, value) => db.prepare(
  'INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(value));

export const recount = (db) => db.prepare(`UPDATE categories SET video_count = (
  SELECT count(*) FROM video_categories vc JOIN videos v ON v.id = vc.video_id
  WHERE vc.category_id = categories.id AND v.status = 'published')`).run();

/** Blokada chowa filmy kategorii. Po odblokowaniu wracają do akceptacji, nigdy prosto na stronę. */
export const setCategoryStatus = (db, id, status) => db.transaction(() => {
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!cat || (cat.locked && status !== 'blocked')) return false;
  db.prepare('UPDATE categories SET status = ? WHERE id = ?').run(status, id);
  if (status === 'blocked') {
    db.prepare(`UPDATE videos SET status = 'hidden', status_reason = 'category'
      WHERE status IN ('published', 'pending') AND id IN (SELECT video_id FROM video_categories WHERE category_id = ?)`).run(id);
  } else {
    db.prepare(`UPDATE videos SET status = 'pending', status_reason = NULL
      WHERE status = 'hidden' AND status_reason = 'category'
        AND id IN (SELECT video_id FROM video_categories WHERE category_id = ?)
        AND NOT EXISTS (SELECT 1 FROM video_categories vc JOIN categories c ON c.id = vc.category_id
          WHERE vc.video_id = videos.id AND c.status = 'blocked')`).run(id);
    // Pełny feed trzeba przejrzeć od nowa, bo wcześniej odrzucone filmy nie trafiły do bazy.
    db.prepare("UPDATE feeds SET last_id = 0, next_run_at = 0 WHERE kind = 'active'").run();
  }
  recount(db);
  return true;
})();
