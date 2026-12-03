import { describe, expect, it } from 'vitest';
import { PLACED_NAMES } from '../../src/sort/label.ts';
import { CERTAINTY, COLOR_MODES, OTHER, PLACED, PLACED_MEANS, certaintyClass, certaintyColor, hexRgb, isColorMode } from '../../web/palette.ts';

/** How light a colour is, near enough to rank steps of one hue. */
const light = (hex: string) => {
  const [r, g, b] = hexRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe('colouring by how sure each project is', () => {
  it('names the codes exactly as the sort does', () => {
    // The server sends a code per chunk. The page's names for them must be the sort's own.
    expect([...PLACED]).toEqual([...PLACED_NAMES]);
    expect(PLACED_MEANS).toHaveLength(PLACED.length);
  });

  it('puts every way of being placed under exactly one colour', () => {
    const held = CERTAINTY.flatMap((c) => [...c.codes]);
    expect([...held].sort()).toEqual(PLACED.map((_, code) => code));
    // Proven stands alone, and so does having no project. What lies between shares a colour.
    expect(CERTAINTY.map((c) => c.codes.map((code) => PLACED[code]))).toEqual([['proven'], ['shared', 'follows', 'as started'], ['unsorted']]);
    for (let code = 0; code < PLACED.length; code++) expect(CERTAINTY[certaintyClass(code)]!.codes).toContain(code);
  });

  it('is one blue, lighter where the project is proven, and grey where there is none', () => {
    const [sure, less, none] = CERTAINTY;
    expect(none.color).toBe(OTHER);
    expect(light(less.color)).toBeLessThan(light(sure.color) - 0.15);
    for (const hex of [sure.color, less.color]) {
      // Blue: the blue channel leads by a clear margin, so neither step reads as grey.
      const [r, g, b] = hexRgb(hex);
      expect(b).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(r);
      expect(b - r).toBeGreaterThan(0.4);
    }
    const [r, , b] = hexRgb(none.color);
    expect(Math.abs(b - r)).toBeLessThan(0.05);
  });

  it('draws a code it does not know as having no project', () => {
    expect(certaintyColor(1)).toBe('#6da7ec');
    for (const code of [2, 3, 4]) expect(certaintyColor(code)).toBe('#256abf');
    expect(certaintyColor(0)).toBe(OTHER);
    expect(certaintyColor(9)).toBe(OTHER);
    expect(certaintyColor(-1)).toBe(OTHER);
  });

  it('is one of the ways to colour', () => {
    expect([...COLOR_MODES]).toEqual(['project', 'time', 'speaker', 'certainty']);
    expect(isColorMode('certainty')).toBe(true);
    expect(isColorMode('sureness')).toBe(false);
  });
});
