import { describe, expect, it } from 'vitest';
import { ARRANGE, LANES, SAVED_ARRANGE, WEEK, arrangeNote, arrangeTimeline, binOf, boxFor, calendarTicks, isArrange, isSavedArrange, laneCount, timeBins } from '../../web/arrange.ts';
import type { ArrangeInput, Arrangement } from '../../web/arrange.ts';

const DAY = 24 * 3600;
const START = Date.UTC(2026, 0, 5) / 1000; // a Monday

/** A deterministic stand-in for Math.random, so every run lays out the same history. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** An invented history: `n` chunks over `days`, spread over `projects` with the first ones largest. */
function history(n: number, days: number, projects: number, seed = 7): ArrangeInput {
  const rand = rng(seed);
  const ts = Array.from({ length: n }, () => START + Math.floor(rand() * days * DAY)).sort((a, b) => a - b);
  // Squaring the draw makes low indices common, which is what "index 0 is the largest" means.
  const project = Array.from({ length: n }, () => Math.min(projects - 1, Math.floor(rand() ** 2 * projects)));
  return { n, ts: Uint32Array.from(ts), project: Uint32Array.from(project), projectNames: Array.from({ length: projects }, (_, i) => `project-${i}`) };
}

const point = (a: Arrangement, i: number) => [a.targets[i * 3]!, a.targets[i * 3 + 1]!, a.targets[i * 3 + 2]!] as const;

function expectInsideBox(a: Arrangement, n: number): void {
  expect(a.targets).toHaveLength(n * 3);
  for (let i = 0; i < n; i++) {
    const [x, y, z] = point(a, i);
    expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
    expect(Math.abs(x)).toBeLessThanOrEqual(a.box.halfW + 1e-6);
    expect(Math.abs(y)).toBeLessThanOrEqual(a.box.halfH + 1e-6);
  }
  expect(a.lines.length % 6).toBe(0);
  expect(a.lines.every(Number.isFinite)).toBe(true);
  for (const m of a.marks) expect(m.at.every(Number.isFinite)).toBe(true);
}

describe('the names of the arrangements', () => {
  it('starts with the map, and every remembered one is a real one', () => {
    expect(ARRANGE[0]).toBe('map');
    for (const name of SAVED_ARRANGE) expect(isArrange(name)).toBe(true);
    expect(new Set(ARRANGE).size).toBe(ARRANGE.length);
  });

  it('accepts only its own names', () => {
    expect(isArrange('timeline')).toBe(true);
    expect(isSavedArrange('timeline')).toBe(true);
    for (const bad of ['', 'Map', 'constructor', '__proto__', 'toString', null, undefined, 3, {}]) {
      expect(isArrange(bad)).toBe(false);
      expect(isSavedArrange(bad)).toBe(false);
    }
  });
});

describe('the box an arrangement fills', () => {
  it('covers the same area whatever the screen shape, wide on a wide screen and tall on a phone', () => {
    for (const aspect of [0.6, 1, 1.6, 2.2]) {
      const box = boxFor(aspect);
      expect(box.halfW * box.halfH).toBeCloseTo(2.25, 9);
      expect(box.halfW / box.halfH).toBeCloseTo(aspect, 9);
    }
  });

  it('does not follow an extreme or broken shape', () => {
    expect(boxFor(40)).toEqual(boxFor(2.2));
    expect(boxFor(0.01)).toEqual(boxFor(0.6));
    for (const bad of [0, -3, NaN, Infinity]) expect(boxFor(bad)).toEqual(boxFor(1.6));
  });
});

describe('the time axis shared with the footer chart', () => {
  it('uses weekly bars for a short history', () => {
    const axis = timeBins([START, START + 10 * DAY, START + 69 * DAY]);
    expect(axis.binSeconds).toBe(WEEK);
    expect(axis.bins).toBe(10);
    expect(binOf(START, axis)).toBe(0);
    expect(binOf(START + 7 * DAY - 1, axis)).toBe(0);
    expect(binOf(START + 7 * DAY, axis)).toBe(1);
    expect(binOf(START + 69 * DAY, axis)).toBe(9);
  });

  it('widens the bars, in whole weeks, when a long history would make them too thin', () => {
    const axis = timeBins([START, START + 3 * 365 * DAY]);
    expect(axis.binSeconds % WEEK).toBe(0);
    expect(axis.binSeconds).toBeGreaterThan(WEEK);
    expect(axis.bins).toBeLessThanOrEqual(60);
    expect(axis.bins * axis.binSeconds).toBeGreaterThan(3 * 365 * DAY);
  });

  it('keeps a moment outside the history inside the bars, and survives no history at all', () => {
    const axis = timeBins([START, START + 30 * DAY]);
    expect(binOf(START - 99 * DAY, axis)).toBe(0);
    expect(binOf(START + 999 * DAY, axis)).toBe(axis.bins - 1);
    expect(timeBins([]).bins).toBe(1);
    expect(timeBins([START]).bins).toBe(1);
  });
});

describe('calendar ticks', () => {
  it('marks months for a history of months, naming the year once', () => {
    const ticks = calendarTicks(Date.UTC(2025, 9, 20) / 1000, Date.UTC(2026, 2, 10) / 1000);
    expect(ticks.map((t) => t.text)).toEqual(['Nov 2025', 'Dec', 'Jan 2026', 'Feb', 'Mar']);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i]!.t).toBeGreaterThan(ticks[i - 1]!.t);
  });

  it('falls back to quarters, then years, as the history gets longer', () => {
    const quarters = calendarTicks(Date.UTC(2024, 1, 10) / 1000, Date.UTC(2026, 1, 10) / 1000).map((t) => t.text);
    expect(quarters).toEqual(['Q2 2024', 'Q3', 'Q4', 'Q1 2025', 'Q2', 'Q3', 'Q4', 'Q1 2026']);
    const years = calendarTicks(Date.UTC(2019, 5, 1) / 1000, Date.UTC(2026, 5, 1) / 1000).map((t) => t.text);
    expect(years).toEqual(['2020', '2021', '2022', '2023', '2024', '2025', '2026']);
  });

  it('gives a history shorter than a month one tick with its date', () => {
    expect(calendarTicks(Date.UTC(2026, 2, 3) / 1000, Date.UTC(2026, 2, 20) / 1000)).toEqual([{ t: Date.UTC(2026, 2, 3) / 1000, text: '2026-03-03' }]);
  });

  it('stops on a corrupt date range instead of spinning', () => {
    expect(calendarTicks(0, 4e12).length).toBeLessThan(2400);
  });
});

describe('timeline lanes', () => {
  it('gives the largest projects a lane each and the rest one to share', () => {
    expect(laneCount(1)).toEqual({ named: 1, lanes: 1 });
    expect(laneCount(LANES)).toEqual({ named: LANES, lanes: LANES });
    // One project too many for its own lane would be alone in the shared one, so it gets its own.
    expect(laneCount(LANES + 1)).toEqual({ named: LANES + 1, lanes: LANES + 1 });
    expect(laneCount(LANES + 2)).toEqual({ named: LANES, lanes: LANES + 1 });
    expect(laneCount(40)).toEqual({ named: LANES, lanes: LANES + 1 });
    expect(laneCount(0).lanes).toBe(1);
  });
});

describe('the timeline arrangement', () => {
  const input = history(4000, 270, 9);
  const a = arrangeTimeline(input, 1.9);
  const axis = timeBins(input.ts);
  const { named, lanes } = laneCount(input.projectNames.length);
  const laneOf = (i: number) => Math.min(input.project[i]!, lanes - 1);

  it('is flat, finite, inside its box and the same every time', () => {
    expect(a.faceOn).toBe(true);
    expectInsideBox(a, input.n);
    for (let i = 0; i < input.n; i++) expect(point(a, i)[2]).toBe(0);
    expect(arrangeTimeline(input, 1.9).targets).toEqual(a.targets);
    expect(a.pitch).toBeGreaterThan(0);
  });

  it('puts later bars further right, with a gap between neighbouring bars', () => {
    const lo = new Array<number>(axis.bins).fill(Infinity);
    const hi = new Array<number>(axis.bins).fill(-Infinity);
    for (let i = 0; i < input.n; i++) {
      const b = binOf(input.ts[i]!, axis);
      lo[b] = Math.min(lo[b]!, point(a, i)[0]);
      hi[b] = Math.max(hi[b]!, point(a, i)[0]);
    }
    let last = -Infinity;
    for (let b = 0; b < axis.bins; b++) {
      if (lo[b] === Infinity) continue;
      expect(lo[b]!).toBeGreaterThan(last + a.pitch * 0.5);
      last = hi[b]!;
    }
  });

  it('keeps each lane to itself, largest project on top', () => {
    const lo = new Array<number>(lanes).fill(Infinity);
    const hi = new Array<number>(lanes).fill(-Infinity);
    for (let i = 0; i < input.n; i++) {
      const l = laneOf(i);
      lo[l] = Math.min(lo[l]!, point(a, i)[1]);
      hi[l] = Math.max(hi[l]!, point(a, i)[1]);
    }
    for (let l = 1; l < lanes; l++) expect(hi[l]!).toBeLessThan(lo[l - 1]! - a.pitch * 0.5);
  });

  it('builds each bar from exactly the chunks of that period and lane, without stacking two on one spot', () => {
    // The bar a point sits in can be read back from its x alone, and must be the chart's bar.
    const binW = (2 * a.box.halfW) / axis.bins;
    const seen = new Set<string>();
    for (let i = 0; i < input.n; i++) {
      const [x, y] = point(a, i);
      expect(Math.floor((x + a.box.halfW) / binW)).toBe(binOf(input.ts[i]!, axis));
      const spot = `${Math.round(x / a.pitch)}:${Math.round(y / a.pitch)}:${laneOf(i)}`;
      expect(seen.has(spot)).toBe(false);
      seen.add(spot);
    }
  });

  it('fills a bar upwards from its baseline in the order things were said', () => {
    const lastY = new Map<number, number>();
    for (let i = 0; i < input.n; i++) {
      const cell = laneOf(i) * axis.bins + binOf(input.ts[i]!, axis);
      const y = point(a, i)[1];
      expect(y).toBeGreaterThanOrEqual((lastY.get(cell) ?? -Infinity) - 1e-9);
      lastY.set(cell, y);
    }
  });

  it('names every lane and dates the axis, and draws a baseline under each lane', () => {
    const names = a.marks.filter((m) => m.kind === 'name');
    expect(names.map((m) => m.text)).toEqual([...input.projectNames.slice(0, named), '3 other projects']);
    expect(names.map((m) => m.project)).toEqual([0, 1, 2, 3, 4, 5, null]);
    const ticks = a.marks.filter((m) => m.kind === 'tick');
    expect(ticks.length).toBeGreaterThan(3);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i]!.at[0]).toBeGreaterThan(ticks[i - 1]!.at[0]);
    // A name sits just under its own lane's bars and above the next lane's; dates sit below everything.
    const lo = new Array<number>(lanes).fill(Infinity);
    const hi = new Array<number>(lanes).fill(-Infinity);
    for (let i = 0; i < input.n; i++) {
      lo[laneOf(i)] = Math.min(lo[laneOf(i)]!, point(a, i)[1]);
      hi[laneOf(i)] = Math.max(hi[laneOf(i)]!, point(a, i)[1]);
    }
    names.forEach((m, l) => {
      expect(m.at[1]).toBeLessThan(lo[l]!);
      if (l + 1 < lanes) expect(m.at[1]).toBeGreaterThan(hi[l + 1]!);
      // Nearer to its own bars than to the lane below.
      if (l + 1 < lanes) expect(lo[l]! - m.at[1]).toBeLessThan(m.at[1] - hi[l + 1]!);
    });
    for (const t of ticks) expect(t.at[1]).toBeLessThan(names[lanes - 1]!.at[1]);
    expect(a.lines.length / 6).toBe(lanes + ticks.length);
  });

  it('reshapes for a phone without losing or stacking anything', () => {
    const tall = arrangeTimeline(input, 0.6);
    expectInsideBox(tall, input.n);
    expect(tall.box.halfH).toBeGreaterThan(tall.box.halfW);
    const spots = new Set<string>();
    for (let i = 0; i < input.n; i++) spots.add(`${Math.round(point(tall, i)[0] / tall.pitch)}:${Math.round(point(tall, i)[1] / tall.pitch)}:${laneOf(i)}`);
    expect(spots.size).toBe(input.n);
  });

  it('handles a history with nothing, one chunk, one project, and one very busy week', () => {
    const none = arrangeTimeline({ n: 0, ts: new Uint32Array(0), project: new Uint32Array(0), projectNames: [] }, 1.6);
    expectInsideBox(none, 0);
    const one = arrangeTimeline({ n: 1, ts: Uint32Array.of(START), project: Uint32Array.of(0), projectNames: ['solo'] }, 1.6);
    expectInsideBox(one, 1);
    expect(one.marks.filter((m) => m.kind === 'name').map((m) => m.text)).toEqual(['solo']);

    // Nine chunks in ten land in a single week of a single project: the fullest bar must still fit its lane.
    const skewed = history(5000, 200, 4, 11);
    const ts = Uint32Array.from(skewed.ts);
    const project = Uint32Array.from(skewed.project);
    for (let i = 500; i < 5000; i++) {
      ts[i] = START + 100 * DAY + (i % 1000);
      project[i] = 0;
    }
    ts.sort();
    const crowded = arrangeTimeline({ ...skewed, ts, project }, 1.9);
    expectInsideBox(crowded, 5000);
    const spots = new Set<string>();
    for (let i = 0; i < 5000; i++) spots.add(`${Math.round(point(crowded, i)[0] / crowded.pitch)}:${Math.round(point(crowded, i)[1] / crowded.pitch)}:${project[i]}`);
    expect(spots.size).toBe(5000);
  });
});

describe('the line under the tabs', () => {
  it('says what each arrangement shows, with the real bar width', () => {
    expect(arrangeNote('map', history(10, 30, 2))).toContain('meaning');
    expect(arrangeNote('timeline', history(10, 30, 2))).toContain('each bar is a week');
    expect(arrangeNote('timeline', history(10, 3 * 365, 2))).toMatch(/each bar is \d+ weeks/);
  });
});
