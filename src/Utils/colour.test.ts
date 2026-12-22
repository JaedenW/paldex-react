import { describe, expect, it } from 'vitest';
import { contrast, textOn } from './colour';
import { elementColours } from './elements';
import { rarityColours } from './rarity';

describe('textOn', () => {
  it('keeps every element and rarity badge readable', () => {
    for (const [name, c] of Object.entries({
      ...elementColours,
      ...rarityColours,
    }))
      expect(contrast(c, textOn(c)), name).toBeGreaterThanOrEqual(4.5);
  });
});
