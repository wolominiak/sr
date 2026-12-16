import { reverse, lookup } from 'node:dns/promises';
import { raw, esc } from './html.js';

export const iso = (t) => new Date(t * 1000).toISOString();
const isoDuration = (s) => `PT${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}H` : ''}${Math.floor(s / 60) % 60 ? `${Math.floor(s / 60) % 60}M` : ''}${s % 60 || s < 60 ? `${s % 60}S` : ''}`;
/** "<" trzeba zakodować, żeby tytuł z feedu nie zamknął znacznika script. */
export const jsonLd = (data) => raw(`<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`);

export const crumbs = (site, items) => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: site + path })) });

export const videoLd = (site, v, description) => ({ '@context': 'https://schema.org', '@type': 'VideoObject', name: v.title, description,
  ...(v.thumb_url && { thumbnailUrl: [v.thumb_url] }), uploadDate: iso(v.published_at ?? v.created_at), ...(v.duration && { duration: isoDuration(v.duration) }),
  embedUrl: v.embed_url, url: `${site}/v/${v.id}/${v.slug}`, isFamilyFriendly: false,
  interactionStatistic: { '@type': 'InteractionCounter', interactionType: { '@type': 'WatchAction' }, userInteractionCount: v.views } });

export const videoEntry = (site, v) => `<url><loc>${esc(`${site}/v/${v.id}/${v.slug}`)}</loc><lastmod>${iso(v.published_at ?? v.created_at)}</lastmod>${v.thumb_url ? `<video:video><video:thumbnail_loc>${esc(v.thumb_url)}</video:thumbnail_loc><video:title>${esc(v.title.slice(0, 100))}</video:title><video:description>${esc(v.title)}</video:description><video:player_loc>${esc(v.embed_url)}</video:player_loc>${v.duration && v.duration <= 28800 ? `<video:duration>${v.duration}</video:duration>` : ''}<video:publication_date>${iso(v.published_at ?? v.created_at)}</video:publication_date><video:family_friendly>no</video:family_friendly></video:video>` : ''}</url>`;

/** Z wklejonego znacznika meta albo samego kodu zostawia tylko kod weryfikacji. */
export const verifyCode = (v) => (/content\s*=\s*["']([^"']+)["']/i.exec(v)?.[1] ?? v).replace(/[^\w-]/g, '').slice(0, 100);

const BOTS = /Googlebot|Google-InspectionTool|bingbot/i;
const HOSTS = /\.(googlebot\.com|google\.com|search\.msn\.com)$/;
const known = new Map();
/** Robot Google lub Bing potwierdzony przez DNS. Sam podpis przeglądarki łatwo podrobić. */
export async function isSearchBot(userAgent, ip, dns = { reverse, lookup }) {
  if (!BOTS.test(userAgent ?? '') || !ip) return false;
  const hit = known.get(ip);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok = false;
  try {
    const check = (async () => {
      const host = (await dns.reverse(ip)).find((h) => HOSTS.test(h));
      return Boolean(host) && (await dns.lookup(host, { all: true })).some((a) => a.address === ip);
    })();
    check.catch(() => {});
    ok = await Promise.race([check, new Promise((r) => { setTimeout(r, 2000, false).unref(); })]);
  } catch { /* brak wpisu DNS: traktujemy jak zwykłego gościa */ }
  if (known.size > 5000) known.clear();
  known.set(ip, { ok, until: Date.now() + (ok ? 86400000 : 600000) });
  return ok;
}
