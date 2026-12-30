import type { Drop } from '../types';

export function compareNumbers(a: string, b: string) {
  return a.localeCompare(b, 'en', { numeric: true });
}

/** Lowercases, and strips accents and curly apostrophes, so searches match loosely */
export function normalise(s: string) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'");
}

export function formatNumber(n: number | null | undefined, digits = 0) {
  return n == null
    ? '–'
    : n.toLocaleString('en', { maximumFractionDigits: digits });
}

/** A drop's chance as text; a first-defeat reward has no percentage */
export const dropChance = (d: Drop) =>
  d.firstDefeat ? 'First defeat' : d.chance == null ? '–' : `${d.chance}%`;

/** "a Lamball", "an Azurobe" */
export const withArticle = (name: string) =>
  `${/^[AEIOU]/i.test(name) ? 'an' : 'a'} ${name}`;

/** URL id for an item or building name; the scrapers use it too */
export function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize('NFKD') // also turns Ⅱ into II
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
