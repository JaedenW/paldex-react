import { activeSkills, palIcon, pals, passiveSkills } from '../data';
import { normalise } from './text';

export interface SearchResult {
  kind: 'Pal' | 'Skill' | 'Passive' | 'Item' | 'Building' | 'Tech';
  label: string;
  detail?: string;
  to: string;
  icon?: string;
}

/** Rank how well a name matches: prefix beats word start beats substring */
export function matchScore(name: string, query: string): number {
  const n = normalise(name),
    q = normalise(query.trim());
  if (!q) return 0;
  if (n === q) return 4;
  if (n.startsWith(q)) return 3;
  if (n.split(/[^\p{L}\p{N}']+/u).some((w) => w.startsWith(q))) return 2;
  return n.includes(q) ? 1 : 0;
}

/** A Paldeck number without its #, leading zeros or letter case: "#005B" and "5b" are both "5b" */
const numberKey = (s: string) =>
  s
    .trim()
    .replace(/^#/, '')
    .replace(/^0+(?=\d)/, '')
    .toLowerCase();

/** Whether a search is a Pal's Paldeck number, written with or without # and leading zeros */
export const isPalNumber = (number: string, query: string) =>
  /^#?\d/.test(query.trim()) && numberKey(number) === numberKey(query);

/** Whether a Paldeck number starts with what has been typed: "5" finds 5, 5B and 50 to 59 */
export const startsPalNumber = (number: string, query: string) => {
  const q = query.trim().replace(/^#/, '').toLowerCase();
  return (
    /^\d/.test(q) &&
    (number.toLowerCase().startsWith(q) || numberKey(number).startsWith(q))
  );
};

export interface Scored {
  score: number;
  result: SearchResult;
}

/** Best matches first, merged across sources by score */
export function topResults(scored: Scored[], limit = 12): SearchResult[] {
  return [...scored]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.result);
}

export function search(query: string, limit = 12): SearchResult[] {
  return topResults(searchScored(query), limit);
}

/** Pals, skills and passives, scored; items and buildings are added by gearSearch */
export function searchScored(query: string): Scored[] {
  const q = query.trim();
  if (!q) return [];
  const scored: Scored[] = [];
  const push = (name: string, result: SearchResult, bonus = 0) => {
    const score = matchScore(name, q);
    if (score) scored.push({ score: score * 10 + bonus, result });
  };
  for (const p of pals) {
    const result: SearchResult = {
      kind: 'Pal',
      label: p.name,
      detail: `#${p.number}`,
      to: `/pal/${p.id}`,
      icon: palIcon(p),
    };
    if (isPalNumber(p.number, q)) scored.push({ score: 100, result });
    else push(p.name, result, 5);
  }
  for (const s of activeSkills) {
    push(s.name, {
      kind: 'Skill',
      label: s.name,
      detail: s.element,
      to: `/skill/${s.id}`,
    });
  }
  for (const s of passiveSkills) {
    push(s.name, { kind: 'Passive', label: s.name, to: `/passives#${s.id}` });
  }
  return scored;
}
