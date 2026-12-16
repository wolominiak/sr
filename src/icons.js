import { raw } from './html.js';

const P = {
  home: '<path d="M4 11 12 4l8 7v9h-5.5v-6h-5v6H4z"/>',
  categories: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  favorites: '<path d="M12 20S4 15 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15 12 20 12 20z"/>',
  up: '<path d="M8 11v9H4v-9zM8 11l4-7c1.6 0 2.4 1.2 2 2.8L13.4 10H19a1.6 1.6 0 0 1 1.5 2l-1.7 6.6A2 2 0 0 1 16.900 20H8"/>',
  down: '<path d="M8 13V4H4v9zM8 13l4 7c1.6 0 2.4-1.2 2-2.800L13.4 14H19a1.600 1.600 0 0 0 1.500-2l-1.700-6.600A2 2 0 0 0 16.900 4H8"/>',
  flag: '<path d="M6 21V4h12l-2.500 4.500L18 13H6"/>',
  next: '<path d="m6 5 9 7-9 7zM18 5v14"/>',
};
export const icon = (name) => raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${P[name] ?? ''}</svg>`);
/** Znak: dwie szpule taśmy w jednym pasku, prawa to przycisk odtwarzania. */
export const mark = raw('<svg class="mark" viewBox="0 0 52 32" aria-hidden="true"><rect width="52" height="32" rx="16" fill="currentColor"/><circle cx="16" cy="16" r="10" fill="#08171d"/><circle cx="16" cy="16" r="3.500" fill="currentColor"/><path d="M31 7.500v17L45.500 16z" fill="#08171d"/></svg>');
