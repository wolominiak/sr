// Zasady dopuszczania treści. Twarde zasady są w kodzie i nie da się ich wyłączyć w panelu.

/** Słowa, które zawsze odrzucają film: brak zgody, ukryta kamera, niepełnoletność. */
const HARD_TERMS = [
  'underage', 'under age', 'minor', 'minors', 'child', 'children', 'kid', 'kids', 'preteen', 'pre teen', 'toddler',
  'rape', 'raped', 'raping', 'forced', 'non consensual', 'nonconsensual', 'without consent', 'against her will',
  'against his will', 'unconscious', 'passed out', 'drugged', 'blackmail', 'blackmailed', 'revenge porn',
  'hidden cam', 'hidden cams', 'hidden camera', 'hidden cameras', 'spy cam', 'spy cams', 'spycam', 'spy camera',
  'voyeur', 'voyeurs', 'voyeurism', 'changing room', 'changing rooms', 'upskirt', 'secretly filmed',
  'secretly recorded', 'leaked', 'deepfake', 'deepfakes', 'deep fake', 'bestiality', 'zoophilia', 'stickam',
];
const YOUNG_AGE = /(^|\D)(1[0-7]|[1-9]) ?(yo|y o|yr old|yrs old|year old|years old)( |$)/;

/** Kategorie zablokowane na start. Admin może je odblokować, gdy ma dokumenty. */
const SOFT_CATEGORIES = [
  'celebrity', 'celebrities', 'amateur', 'amateurs', 'homemade', 'casting', 'exhibitionism', 'exhibitionist', 'flashing',
  'chaturbate', 'bongacams', 'cam4', 'stripchat', 'myfreecams', 'camsoda', 'livejasmin', 'webcam', 'webcams', 'onlyfans',
  'runetki', 'ruscams', 'xlovecam', 'selfshot', 'dilettante', 'locker room',
  'teen', 'teens', 'schoolgirl', 'emo', 'old young', 'old and young', 'drunk', 'sleeping', 'public',
];

export const norm = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const hasTerm = (normText, term) => ` ${normText} `.includes(` ${term} `);

export function hardMatch(text) {
  const n = norm(text);
  const term = HARD_TERMS.find((t) => hasTerm(n, t));
  if (term) return term;
  return YOUNG_AGE.test(n) ? 'wiek poniżej 18 lat' : null;
}

export function customMatch(text, terms) {
  const n = norm(text);
  return terms.find((t) => t && hasTerm(n, t)) ?? null;
}

export function defaultCategoryState(name) {
  if (hardMatch(name)) return { status: 'blocked', locked: 1 };
  const n = norm(name);
  if (SOFT_CATEGORIES.some((t) => hasTerm(n, t)) || hasTerm(n, 'ai')) return { status: 'blocked', locked: 0 };
  return { status: 'active', locked: 0 };
}

export const slugify = (s) => norm(s).replace(/ł/g, 'l').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'x';
