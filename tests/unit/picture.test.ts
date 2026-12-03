import { describe, expect, it } from 'vitest';
import { ARRANGE } from '../../web/arrange.ts';
import { forPicture, litShare, paint, paintCaption, pictureCaption, pictureCrop, pictureName } from '../../web/picture.ts';
import type { Brush, Drawn, PictureType } from '../../web/picture.ts';

/** What is on screen over a picture of islands and of the map. Every name here is invented. */
const box = { x: 100, y: 200, w: 80, h: 18, opacity: 1 };
const screen: Drawn[] = [
  { ...box, kind: 'name', text: 'atlas', note: '1,065' },
  { ...box, kind: 'name', text: 'harbor', x: 300 },
  { ...box, kind: 'region', text: 'reverb · octave', x: 500, opacity: 0.6 },
  { ...box, kind: 'other', text: 'Unsorted', note: '40', muted: true, x: 700 },
  { ...box, kind: 'other', text: 'Feb 2026', quiet: true, y: 400 },
  { ...box, kind: 'other', text: '#1', note: '48', marked: true, y: 440 },
  // Fading out, or with no box: not readable on screen, so not in a picture either.
  { ...box, kind: 'other', text: 'Mar', opacity: 0.03 },
  { ...box, kind: 'name', text: 'kiln', w: 0 },
];

/** Stands in for a canvas: keeps what was written and where, and measures seven pixels a letter. */
function recorder() {
  const wrote: { text: string; x: number; y: number; fill: string; alpha: number }[] = [];
  const plates: { x: number; y: number; w: number; h: number }[] = [];
  const bars: { x: number; y: number; w: number; h: number }[] = [];
  const brush = {
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'start',
    fillStyle: '',
    globalAlpha: 1,
    letterSpacing: '0px',
    measureText: (text: string) => ({ width: text.length * 7 + 1 }) as TextMetrics,
    fillText(text: string, x: number, y: number) {
      wrote.push({ text, x, y, fill: String(this.fillStyle), alpha: this.globalAlpha });
    },
    fillRect: (x: number, y: number, w: number, h: number) => void bars.push({ x, y, w, h }),
    beginPath: () => {},
    fill: () => {},
    rect: () => {},
    roundRect: (x: number, y: number, w: number, h: number) => void plates.push({ x, y, w, h }),
  };
  return { brush: brush as unknown as Brush, wrote, plates, bars, raw: brush };
}
const type: PictureType = { family: 'monospace', size: 10.5, spacing: 1, weight: '400', text: '#fff', muted: '#888', plate: 'rgba(0,0,0,0.5)', accent: '#fc8' };

describe('a picture of the view: what is written on it', () => {
  it('keeps every readable piece of text when names are wanted', () => {
    const kept = forPicture(screen, true);
    expect(kept.map((d) => d.text)).toEqual(['atlas', 'harbor', 'reverb · octave', 'Unsorted', 'Feb 2026', '#1']);
    expect(kept[0]).toEqual(screen[0]);
    // Copies: the picture's list can be changed without touching what is on screen.
    expect(kept[0]).not.toBe(screen[0]);
  });

  it('leaves out project names and the words of the map without them, and keeps dates and counts', () => {
    const kept = forPicture(screen, false);
    // atlas had a count beside it, which stays where the name stood. harbor had none, so nothing of it is left.
    expect(kept.map((d) => [d.text, d.note])).toEqual([
      ['1,065', undefined],
      ['Unsorted', '40'],
      ['Feb 2026', undefined],
      ['#1', '48'],
    ]);
    expect(kept[0]).toMatchObject({ kind: 'other', x: 100, y: 200, w: 80, h: 18 });
    const written = JSON.stringify(kept);
    for (const secret of ['atlas', 'harbor', 'kiln', 'reverb', 'octave']) expect(written).not.toContain(secret);
    // Nothing is left that is still called a name or a region.
    expect(kept.every((d) => d.kind === 'other')).toBe(true);
    expect(screen[0]!.text).toBe('atlas');
  });

  it('paints each piece where it stood, in capitals, and nothing that was left out', () => {
    const withNames = recorder();
    expect(paint(withNames.brush, forPicture(screen, true), type)).toBe(6);
    expect(withNames.wrote.map((w) => w.text)).toEqual(['ATLAS', '1,065', 'HARBOR', 'REVERB · OCTAVE', 'UNSORTED', '40', 'FEB 2026', '#1', '48']);
    expect(withNames.raw.letterSpacing).toBe('1px');
    expect(withNames.raw.font).toBe('400 10.5px monospace');
    // A name is in the text colour and its count in the quieter one. A date and the unsorted group are quiet too.
    expect(withNames.wrote.map((w) => w.fill)).toEqual(['#fff', '#888', '#fff', '#fff', '#888', '#888', '#888', '#fff', '#888']);
    // The map's words are fainter on screen, and as faint in the picture.
    expect(withNames.wrote.find((w) => w.text === 'REVERB · OCTAVE')!.alpha).toBe(0.6);
    expect(withNames.raw.globalAlpha).toBe(1);
    // Every piece is centred on the box it had: "ATLAS" and "1,065" are 35 pixels each, 8 apart, 6 either side.
    const first = withNames.plates[0]!;
    expect(first).toEqual({ x: 140 - 45, y: 200, w: 90, h: 18 });
    expect(withNames.wrote[0]).toMatchObject({ x: 140 - 45 + 6, y: 209 });
    expect(withNames.wrote[1]).toMatchObject({ x: 140 - 45 + 6 + 35 + 8, y: 209 });
    // A date has no plate behind it. The row being read has one, and the bar on its left.
    expect(withNames.plates).toHaveLength(5);
    expect(withNames.bars).toEqual([{ x: withNames.plates[4]!.x, y: 440, w: 2, h: 18 }]);

    const without = recorder();
    expect(paint(without.brush, forPicture(screen, false), type)).toBe(4);
    expect(without.wrote.map((w) => w.text)).toEqual(['1,065', 'UNSORTED', '40', 'FEB 2026', '#1', '48']);
    // The count stands in the middle of where "atlas 1,065" stood.
    expect(without.plates[0]).toEqual({ x: 140 - 23.5, y: 200, w: 47, h: 18 });
  });

  it('writes a caption that names the view and counts, in the same type', () => {
    const { brush, wrote, raw } = recorder();
    paintCaption(brush, { x: 20, y: 500 }, 'LOCI', 'timeline · 6,000 chunks', type);
    expect(wrote).toEqual([
      { text: 'LOCI', x: 20, y: 500, fill: '#fff', alpha: 1 },
      { text: 'TIMELINE · 6,000 CHUNKS', x: 20 + 29 + 10, y: 500, fill: '#888', alpha: 1 },
    ]);
    expect(raw.letterSpacing).toBe('1px');
  });
});

describe('a picture of the view: the line under it', () => {
  it('names the view and counts the history', () => {
    expect(pictureCaption('timeline', 6000)).toBe('timeline · 6,000 chunks');
    expect(pictureCaption('map', 1)).toBe('map · 1 chunk');
    expect(pictureCaption('echoes', 0)).toBe('echoes · 0 chunks');
  });

  it('owns up to what narrows the view, and names a project only when names are wanted', () => {
    expect(pictureCaption('projects', 6000, { project: 'atlas' })).toBe('projects · 6,000 chunks · atlas only');
    expect(pictureCaption('projects', 6000, { project: null })).toBe('projects · 6,000 chunks · one project only');
    expect(pictureCaption('clock', 6000, { until: '2026-05-01' })).toBe('clock · 6,000 chunks · up to 2026-05-01');
    expect(pictureCaption('ties', 6000, { project: null, until: '2026-05-01' })).toBe('ties · 6,000 chunks · one project only · up to 2026-05-01');
    expect(pictureCaption('map', 6000, { until: '' })).toBe('map · 6,000 chunks');
  });
});

describe('a picture of the view: which part of the screen it takes', () => {
  const view = { w: 1440, h: 900 };
  // Free room between a panel on the left, the search bar above and the chart below.
  const free = { cx: 828, cy: 448, w: 1176, h: 640 };

  it('takes the free room for a shape, which is framed in the middle of it', () => {
    expect(pictureCrop(view, free, false, [])).toEqual({ x: 240, y: 128, w: 1176, h: 640 });
  });

  it('takes the largest box round the middle of the view for the map', () => {
    // The map is drawn round (720, 450). The room reaches 480 left of that and 696 right: 480 each way.
    // It reaches 322 above and 318 below: 318 each way.
    expect(pictureCrop(view, free, true, [])).toEqual({ x: 240, y: 132, w: 960, h: 636 });
    // A view whose middle is under a panel has no such box, and keeps the free room.
    expect(pictureCrop(view, { cx: 1100, cy: 448, w: 600, h: 640 }, true, [])).toEqual({ x: 800, y: 128, w: 600, h: 640 });
  });

  it('widens to take in text written just outside, with some air, and never leaves the view', () => {
    const texts = [
      { x: 200, y: 400, w: 60, h: 16 },
      { x: 1400, y: 880, w: 80, h: 16 },
    ];
    expect(pictureCrop(view, free, false, texts)).toEqual({ x: 186, y: 128, w: 1440 - 186, h: 900 - 128 });
    expect(pictureCrop(view, free, false, texts, 0)).toEqual({ x: 200, y: 128, w: 1440 - 200, h: 896 - 128 });
    // Whole pixels, and something to save even from a view with no room at all.
    expect(pictureCrop({ w: 390.5, h: 844 }, { cx: 195.25, cy: 400.5, w: 358.5, h: 301 }, false, [])).toEqual({ x: 16, y: 250, w: 359, h: 301 });
    expect(pictureCrop({ w: 0, h: 0 }, { cx: 0, cy: 0, w: 120, h: 120 }, true, [])).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});

describe('a picture of the view: its file and whether it came out', () => {
  it('is named for the view and the day', () => {
    expect(pictureName('timeline', new Date(2026, 11, 2, 23, 59))).toBe('loci-timeline-2026-12-02.png');
    expect(pictureName('map', new Date(2027, 0, 9))).toBe('loci-map-2027-01-09.png');
    for (const name of ARRANGE) expect(pictureName(name, new Date(2026, 5, 15))).toMatch(/^loci-[a-z]+-2026-06-15\.png$/);
  });

  it('can tell a picture of the points from one of nothing but background', () => {
    const clear: [number, number, number] = [3, 4, 7];
    const blank = new Uint8ClampedArray(4 * 100);
    for (let i = 0; i < 100; i++) blank.set([3, 4, 7, 255], i * 4);
    expect(litShare(blank, clear, 1)).toBe(0);
    // Compression and blending move a background pixel a step or two. That is still background.
    blank.set([6, 7, 10, 255], 40);
    expect(litShare(blank, clear, 1)).toBe(0);
    const some = blank.slice();
    for (let i = 0; i < 25; i++) some.set([120, 160, 220, 255], i * 16);
    expect(litShare(some, clear, 1)).toBe(0.25);
    expect(litShare(some, clear, 4)).toBe(1);
    expect(litShare([], clear)).toBe(0);
  });
});
