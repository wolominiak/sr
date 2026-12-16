import { XMLParser } from 'fast-xml-parser';

export const FIELDS = {
  external_id: 'ID filmu', title: 'Tytuł', embed: 'Kod embed / adres playera', thumb: 'Miniatura',
  duration: 'Czas trwania', categories: 'Kategorie', tags: 'Tagi', page_url: 'Adres strony filmu', description: 'Opis',
};

/** Cudzysłów otwiera pole tylko na jego początku, więc surowy kod iframe w feedzie nie psuje wierszy. */
export function parseCsv(text, sep) {
  const rows = [];
  let row = [], i = 0;
  const n = text.length;
  while (i < n) {
    let value = null;
    if (text[i] === '"') {
      let j = i + 1, buf = '';
      for (;;) {
        const q = text.indexOf('"', j);
        if (q < 0) break;
        const next = text[q + 1];
        if (next === '"') { buf += text.slice(j, q + 1); j = q + 2; continue; }
        if (next === undefined || next === sep || next === '\n' || next === '\r') {
          value = buf + text.slice(j, q); i = q + 1;
        }
        break;
      }
    }
    if (value === null) {
      let e = i;
      while (e < n && text[e] !== sep && text[e] !== '\n') e++;
      value = text.slice(i, e).replace(/\r$/, ''); i = e;
    }
    row.push(value.trim());
    if (text[i] === '\r') i++;
    if (text[i] === sep) { i++; if (i >= n) row.push(''); continue; }
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = []; i++;
  }
  if (row.length) rows.push(row);
  return rows;
}

function guessSeparator(text) {
  const lines = text.slice(0, 200000).split('\n').filter((l) => l.trim()).slice(0, 20);
  let best = ['|', 0];
  for (const sep of ['|', '\t', ';', ',']) {
    const counts = parseCsv(lines.join('\n'), sep).map((r) => r.length);
    const same = counts.filter((c) => c === counts[0]).length / (counts.length || 1);
    const score = counts[0] > 1 ? same * 10 + Math.min(counts[0], 9) / 10 : 0;
    if (score > best[1] + 0.95) best = [sep, score];
  }
  return best[0];
}

const scalar = (v) => {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(scalar).filter(Boolean).join(',');
  if (typeof v === 'object') return scalar(v['#text'] ?? v.name ?? v.title ?? v['@url'] ?? v.url ?? v.src ?? Object.values(v));
  return String(v).trim();
};

/** Znajduje w JSON lub XML największą listę obiektów, czyli listę filmów. */
function findRecords(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return [];
  if (Array.isArray(node)) return node.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  let best = [];
  for (const v of Object.values(node)) {
    const r = findRecords(v, depth + 1);
    if (r.length > best.length) best = r;
  }
  return best;
}

function recordsToTable(records) {
  const keys = [...new Set(records.slice(0, 200).flatMap((r) => Object.keys(r)))];
  return { columns: keys, rows: records.map((r) => keys.map((k) => scalar(r[k]))) };
}

const isUrl = (v) => /^(https?:)?\/\/\S+$/i.test(v);
const isIframe = (v) => /<(iframe|embed)\b/i.test(v);

export function parseFeed(input, { format = 'auto', separator = 'auto' } = {}) {
  const text = input.replace(/^﻿/, '').trim();
  if (!text) return { format: 'pusty', columns: [], rows: [] };
  if (/^<!doctype html|^<html/i.test(text)) throw new Error('Link zwrócił stronę HTML zamiast feedu. Sprawdź, czy działa bez logowania.');
  let f = format;
  if (f === 'auto') f = /^[[{]/.test(text) ? 'json' : /^<(\?xml|rss|feed|videos|items|channel)/i.test(text) ? 'xml' : 'csv';
  if (f === 'json') {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('Nieprawidłowy JSON w feedzie.'); }
    return { format: f, ...recordsToTable(findRecords(data)) };
  }
  if (f === 'xml') {
    const data = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, processEntities: true,
      isArray: (name) => ['item', 'video', 'entry'].includes(name) }).parse(text);
    return { format: f, ...recordsToTable(findRecords(data)) };
  }
  const sep = separator === 'auto' ? guessSeparator(text) : separator === 'tab' ? '\t' : separator;
  let rows = parseCsv(text, sep);
  const looksData = (r) => r.some((c) => isUrl(c) || isIframe(c) || /^\d+$/.test(c));
  let columns = null;
  if (rows.length > 1 && !looksData(rows[0]) && looksData(rows[1])) { columns = rows[0]; rows = rows.slice(1); }
  const width = Math.max(0, ...rows.slice(0, 100).map((r) => r.length), columns?.length ?? 0);
  columns = Array.from({ length: width }, (_, i) => columns?.[i]?.replace(/^#/, '') || `Kolumna ${i + 1}`);
  return { format: 'csv', separator: sep, columns, rows };
}

const HEADER_HINTS = [
  ['embed', /embed|iframe|player/i], ['thumb', /thumb|image|img|poster|screen|preview/i], ['duration', /dur|length|runtime/i],
  ['categories', /categor|channel|niche/i], ['tags', /tag|keyword/i], ['description', /descr/i], ['title', /title|name/i],
  ['external_id', /^(video[ _-]?)?id$|guid/i], ['page_url', /url|link/i],
];

/** Rozpoznaje kolumny po nazwach, a gdy ich brak - po zawartości. */
export function detectMapping({ columns, rows }) {
  const sample = rows.slice(0, 80);
  const map = {};
  const used = new Set();
  const set = (field, i) => { if (i !== undefined && i >= 0 && map[field] === undefined && !used.has(i)) { map[field] = i; used.add(i); } };
  const stats = columns.map((_, i) => {
    const vals = sample.map((r) => r[i] ?? '').filter(Boolean);
    const share = (fn) => (vals.length ? vals.filter(fn).length / vals.length : 0);
    return {
      i, filled: vals.length,
      iframe: share(isIframe), url: share(isUrl),
      image: share((v) => /^(https?:)?\/\/\S+?\.(jpe?g|png|webp|avif)/i.test(v)),
      embedUrl: share((v) => isUrl(v) && /embed|player/i.test(v)),
      int: share((v) => /^\d+$/.test(v)), clock: share((v) => /^\d{1,3}:\d{2}(:\d{2})?$/.test(v)),
      date: share((v) => /^\d{4}-\d{2}-\d{2}/.test(v)),
      unique: vals.length ? new Set(vals).size / vals.length : 0,
      list: share((v) => /[,;|]/.test(v)), len: vals.reduce((a, v) => a + v.length, 0) / (vals.length || 1),
      avg: vals.reduce((a, v) => a + (Number(v) || 0), 0) / (vals.length || 1),
    };
  }).filter((s) => s.filled);
  const free = () => stats.filter((s) => !used.has(s.i));

  set('embed', free().find((s) => s.iframe > 0.8)?.i);
  if (columns.some((c) => !/^Kolumna \d+$/.test(c))) {
    for (const [field, re] of HEADER_HINTS) set(field, columns.findIndex((c, i) => !used.has(i) && re.test(c)));
  }
  set('thumb', free().find((s) => s.image > 0.8)?.i);
  set('embed', free().find((s) => s.embedUrl > 0.8)?.i);
  set('page_url', free().find((s) => s.url > 0.8)?.i);
  set('duration', free().find((s) => s.clock > 0.8)?.i);
  const ints = free().filter((s) => s.int > 0.95).sort((a, b) => b.unique - a.unique || b.avg - a.avg);
  if (ints.length && (ints[0].unique > 0.98) && (sample.length > 1 || ints[0].avg > 20000 || ints.length > 1)) set('external_id', ints[0].i);
  set('duration', ints.find((s) => !used.has(s.i) && s.avg > 10)?.i);
  const texts = free().filter((s) => s.url < 0.2 && s.int < 0.5 && s.date < 0.5 && s.iframe < 0.2);
  set('title', [...texts].sort((a, b) => (b.unique * 2 - b.list * 1.5 + Math.min(b.len, 60) / 60) - (a.unique * 2 - a.list * 1.5 + Math.min(a.len, 60) / 60))[0]?.i);
  // Kategorie mają zwykle mniej pozycji i wielkie litery, tagi są dłuższą listą małymi literami.
  const score = (s) => {
    const cells = sample.map((r) => splitList(r[s.i])).filter((x) => x.length);
    const all = cells.flat();
    return all.length / (cells.length || 1) - 4 * (all.filter((x) => /^\p{Lu}/u.test(x)).length / (all.length || 1)) + s.unique;
  };
  const lists = texts.filter((s) => !used.has(s.i) && s.len > 1).map((s) => ({ i: s.i, score: score(s) })).sort((a, b) => a.score - b.score);
  set('categories', lists[0]?.i);
  set('tags', lists[1]?.i);
  return map;
}

export function embedUrl(value) {
  let v = String(value ?? '').trim();
  if (isIframe(v)) v = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(v)?.slice(1).find(Boolean) ?? '';
  v = v.replace(/&amp;/g, '&');
  if (v.startsWith('//')) v = `https:${v}`;
  try {
    const u = new URL(v);
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.protocol === 'https:' && !u.username ? u : null;
  } catch { return null; }
}

export function seconds(value) {
  const v = String(value ?? '').trim();
  if (/^\d+$/.test(v)) return Number(v) || null;
  if (/^\d{1,3}(:\d{2}){1,2}$/.test(v)) return v.split(':').reduce((a, p) => a * 60 + Number(p), 0);
  const m = /^(?:(\d+)\s*h\w*)?\s*(?:(\d+)\s*m\w*)?\s*(?:(\d+)\s*s\w*)?$/i.exec(v);
  return m && v ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) || null : null;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#039': "'", nbsp: ' ' };
export const cleanText = (v) => String(v ?? '').replace(/<[^>]*>/g, ' ')
  .replace(/&(#?\w+);/g, (m, e) => ENT[e] ?? m).replace(/\s+/g, ' ').trim();

export const splitList = (v) => [...new Set(cleanText(v).split(/\s*[,;|]\s*/).filter((x) => x && x.length <= 40))].slice(0, 30);

/** TubeCorporate w kolumnie opisu podaje zwykle pełny tytuł, gdy w kolumnie tytułu jest ucięty. */
export function fullTitle(title, description) {
  const start = title.replace(/\s*(\.{2,}|\u2026)$/, '');
  if (start.length >= 10 && description.length > title.length && description.toLowerCase().startsWith(start.toLowerCase())) {
    return { title: description.length <= 200 ? description : description.slice(0, description.lastIndexOf(' ', 200)), description: '' };
  }
  return { title, description: description.length > title.length + 30 && !description.toLowerCase().startsWith(start.toLowerCase()) ? description.slice(0, 2000) : '' };
}

export function toItem(row, map) {
  const get = (f) => (map[f] === undefined || map[f] === null ? '' : row[map[f]] ?? '');
  const embed = embedUrl(get('embed'));
  const thumb = embedUrl(splitList(get('thumb'))[0] || get('thumb'));
  let external = cleanText(get('external_id')).slice(0, 120);
  if (!external && embed) external = (embed.pathname.match(/\d{3,}/g)?.at(-1)) ?? `${embed.host}${embed.pathname}${embed.search}`.slice(0, 300);
  return {
    external_id: external, ...fullTitle(cleanText(get('title')).slice(0, 200), cleanText(get('description'))), embed, thumb: thumb?.href ?? null,
    duration: seconds(get('duration')), categories: splitList(get('categories')), tags: splitList(get('tags')),
  };
}
