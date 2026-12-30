import { describe, expect, it } from 'vitest';
import { isPalNumber, matchScore, search, startsPalNumber } from './search';

describe('matchScore', () => {
  it('ranks exact over prefix over word start over substring', () => {
    expect(matchScore('Lamball', 'lamball')).toBeGreaterThan(
      matchScore('Lamball', 'lam')
    );
    expect(matchScore('Lamball', 'lam')).toBeGreaterThan(
      matchScore('Foxparks Cryst', 'cry')
    );
    expect(matchScore('Foxparks Cryst', 'cry')).toBeGreaterThan(
      matchScore('Lamball', 'mba')
    );
    expect(matchScore('Lamball', 'zzz')).toBe(0);
  });

  it('ignores accents, case and the kind of apostrophe', () => {
    expect(matchScore('Lamball', 'LAM')).toBe(3);
    expect(matchScore('Pokéball', 'pokeb')).toBe(3);
    expect(matchScore("Demon's Hand", 'demon’s')).toBe(3);
  });

  it('counts a word in brackets as the start of a word', () => {
    expect(matchScore('Schematic (Rare)', 'rare')).toBe(2);
  });
});

describe('isPalNumber', () => {
  it('ignores #, leading zeros and letter case', () => {
    for (const q of ['005B', '#005b', '5b', '05B'])
      expect(isPalNumber('005B', q)).toBe(true);
    expect(isPalNumber('005', '5')).toBe(true);
    expect(isPalNumber('005B', '5')).toBe(false);
    expect(isPalNumber('050', '5')).toBe(false);
  });

  it('only matches searches that start with a digit', () => {
    expect(isPalNumber('005B', 'b')).toBe(false);
  });
});

describe('startsPalNumber', () => {
  it('matches the start of a number, with or without its zeros', () => {
    for (const q of ['5', '5b', '#5', '005', '005B'])
      expect(startsPalNumber('005B', q), q).toBe(true);
    expect(startsPalNumber('050', '5')).toBe(true);
    expect(startsPalNumber('050', '005')).toBe(false);
    expect(startsPalNumber('005B', 'b')).toBe(false);
    expect(startsPalNumber('005', '')).toBe(false);
  });
});

describe('search', () => {
  it('finds a Pal by name and by Paldeck number', () => {
    expect(search('lamball')[0].to).toBe('/pal/lamball');
    expect(search('#001')[0].to).toBe('/pal/lamball');
    expect(search('1')[0].to).toBe('/pal/lamball');
  });

  it('returns nothing for an empty query', () => {
    expect(search('  ')).toEqual([]);
  });
});
