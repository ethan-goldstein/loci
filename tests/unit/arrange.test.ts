import { describe, expect, it } from 'vitest';
import { AROUND, ARRANGE, CLOCK, ECHO, ECHO_ROWS, LANES, LINKS_DRAWN, RING, SAVED_ARRANGE, STRATA, WEEK, arrangeAround, arrangeClock, arrangeEchoes, arrangeStrata, arrangeTies, clockDial, echoRows, clockRadius, joinsProjects, projectTies, ringArcs, utcHour, widestPlane, aroundScale, arrangeNote, quietBearing, ringLevels, arrangeProjects, arrangeSessions, arrangeTimeline, binOf, boxFor, calendarTicks, claimOrder, isArrange, isSavedArrange, laneCount, projectIslands, sessionDiscs, shelfPack, timeBins } from '../../web/arrange.ts';
import type { ArrangeInput, Arrangement, EchoGroup } from '../../web/arrange.ts';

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

/**
 * The same history with a place in the map for every chunk: each project is a lopsided blob
 * somewhere of its own, with a few chunks that strayed far from it.
 */
function mapped(input: ArrangeInput, seed = 11): ArrangeInput {
  const rand = rng(seed);
  const projects = input.projectNames.length;
  const centre = Array.from({ length: projects }, () => [rand() * 6 - 3, rand() * 6 - 3, rand() * 6 - 3]);
  const home = new Float32Array(input.n * 3);
  for (let i = 0; i < input.n; i++) {
    const c = centre[input.project[i]!]!;
    const far = rand() < 0.02 ? 9 : 1;
    home[i * 3] = c[0]! + (rand() + rand() - 1) * 0.9 * far;
    home[i * 3 + 1] = c[1]! + (rand() + rand() - 1) * 0.4 * far;
    home[i * 3 + 2] = c[2]! + (rand() + rand() - 1) * 0.6 * far;
  }
  return { ...input, home };
}

const point = (a: Arrangement, i: number) => [a.targets[i * 3]!, a.targets[i * 3 + 1]!, a.targets[i * 3 + 2]!] as const;

function expectInsideBox(a: Arrangement, n: number): void {
  expect(a.targets).toHaveLength(n * 3);
  for (let i = 0; i < n; i++) {
    const [x, y, z] = point(a, i);
    expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
    expect(Math.abs(x)).toBeLessThanOrEqual(a.box.halfW + 1e-6);
    expect(Math.abs(y)).toBeLessThanOrEqual(a.box.halfH + 1e-6);
    // A shape that says how deep it is stays inside that too. (One looked at face on does not say:
    // the islands keep a little of the map's depth, which the box has no need to count.)
    if (a.box.halfD !== undefined) expect(Math.abs(z)).toBeLessThanOrEqual(a.box.halfD + 1e-6);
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
    for (const name of ['map', 'timeline', 'projects', 'sessions']) {
      expect(isArrange(name)).toBe(true);
      expect(isSavedArrange(name)).toBe(true);
    }
    // Around needs a selected point, so it is a real arrangement but never a remembered one.
    expect(isArrange('around')).toBe(true);
    expect(isSavedArrange('around')).toBe(false);
    // Echoes needs the list of what is repeated, which the page can ask for by itself, so it is remembered.
    expect(isArrange('echoes')).toBe(true);
    expect(isSavedArrange('echoes')).toBe(true);
    expect(ARRANGE).toHaveLength(9); // one for each of the keys 1 to 9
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

  it('makes a lane as tall as its fullest bar needs, so one busy week does not shrink every dot', () => {
    // Nine chunks in ten land in one week of the largest project; the other three lanes stay quiet.
    const skewed = history(5000, 200, 4, 11);
    const ts = Uint32Array.from(skewed.ts);
    const project = Uint32Array.from(skewed.project);
    for (let i = 500; i < 5000; i++) {
      ts[i] = START + 100 * DAY + (i % 1000);
      project[i] = 0;
    }
    ts.sort();
    const crowded = arrangeTimeline({ ...skewed, ts, project }, 1.9);
    const lanes = 4;
    const height = 2 * crowded.box.halfH;
    // The baselines are the first guide lines, one per lane, top to bottom.
    const base = Array.from({ length: lanes }, (_, l) => crowded.lines[l * 6 + 1]!);
    for (let l = 1; l < lanes; l++) expect(base[l]!).toBeLessThan(base[l - 1]!);
    const tall = [crowded.box.halfH - base[0]!, ...base.slice(1).map((y, l) => base[l]! - y)];
    // The busy lane takes over two fifths of the picture, where equal lanes would give it under a quarter.
    expect(tall[0]!).toBeGreaterThan(height * 0.4);
    // A quiet lane keeps a real height of its own: room for its bars and its name.
    for (let l = 1; l < lanes; l++) {
      expect(tall[l]!).toBeGreaterThan(height * 0.06);
      expect(tall[l]!).toBeLessThan(tall[0]!);
    }
    // Every lane's bars stay inside the lane: above its baseline, below the lane above's.
    const hi = new Array<number>(lanes).fill(-Infinity);
    for (let i = 0; i < 5000; i++) {
      const y = point(crowded, i)[1];
      expect(y).toBeGreaterThan(base[project[i]!]!);
      hi[project[i]!] = Math.max(hi[project[i]!]!, y);
    }
    expect(hi[0]!).toBeLessThan(crowded.box.halfH);
    for (let l = 1; l < lanes; l++) expect(hi[l]!).toBeLessThan(base[l - 1]! - crowded.pitch);
    // The dots are larger than equal lanes could allow: the fullest bar is taller than an equal lane.
    let top = -Infinity;
    for (let i = 0; i < 5000; i++) if (project[i] === 0) top = Math.max(top, point(crowded, i)[1]);
    expect(top - base[0]!).toBeGreaterThan(height / lanes);

    // An even history keeps its lanes close to even: nothing is squeezed that does not need to be.
    const even = arrangeTimeline(history(4000, 270, 3, 5), 1.9);
    const evenBase = [0, 1, 2].map((l) => even.lines[l * 6 + 1]!);
    const evenTall = [even.box.halfH - evenBase[0]!, evenBase[0]! - evenBase[1]!, evenBase[1]! - evenBase[2]!];
    expect(Math.min(...evenTall)).toBeGreaterThan(Math.max(...evenTall) * 0.2);
  });
});

describe('standing discs on shelves', () => {
  const sizes = (n: number, seed: number) => {
    const rand = rng(seed);
    return Array.from({ length: n }, () => 0.2 + rand() ** 3 * 4);
  };
  const opts = { gap: 0.1, band: 0.1, align: 'start' as const };

  it('keeps every disc whole, inside the box and clear of the others, on wide and tall screens', () => {
    for (const aspect of [0.6, 1, 1.6, 2.2]) {
      for (const n of [1, 2, 7, 40, 300]) {
        const radii = sizes(n, n + 3);
        const box = boxFor(aspect);
        const packed = shelfPack(radii, box, opts);
        expect(packed.scale).toBeGreaterThan(0);
        for (let i = 0; i < n; i++) {
          const r = radii[i]! * packed.scale;
          expect(Math.abs(packed.x[i]!) + r).toBeLessThanOrEqual(box.halfW + 1e-5);
          expect(Math.abs(packed.y[i]!) + r).toBeLessThanOrEqual(box.halfH + 1e-5);
          for (let j = 0; j < i; j++) {
            const apart = Math.hypot(packed.x[i]! - packed.x[j]!, packed.y[i]! - packed.y[j]!);
            expect(apart).toBeGreaterThan((radii[i]! + radii[j]!) * packed.scale);
          }
        }
      }
    }
  });

  it('reads like a page: left to right along a shelf, then the next shelf down, every disc touching its shelf', () => {
    const radii = sizes(60, 5);
    const packed = shelfPack(radii, boxFor(1.6), opts);
    expect(packed.shelves.length).toBeGreaterThan(1);
    expect(packed.shelves.reduce((a, s) => a + s.count, 0)).toBe(60);
    let next = 0;
    let above = Infinity;
    for (const shelf of packed.shelves) {
      expect(shelf.first).toBe(next);
      expect(shelf.y).toBeLessThan(above);
      for (let i = shelf.first; i < shelf.first + shelf.count; i++) {
        if (i > shelf.first) expect(packed.x[i]!).toBeGreaterThan(packed.x[i - 1]!);
        expect(packed.y[i]! - radii[i]! * packed.scale).toBeCloseTo(shelf.y, 5);
      }
      // The band under a shelf is kept clear for its names.
      above = shelf.y - opts.band;
      next += shelf.count;
    }
    // A shelf that is not full starts at the same left edge as the others, or sits in the middle.
    const lefts = packed.shelves.map((s) => packed.x[s.first]! - radii[s.first]! * packed.scale * (1 + opts.gap));
    for (const left of lefts) expect(left).toBeCloseTo(lefts[0]!, 5);
    const centred = shelfPack(radii, boxFor(1.6), { ...opts, align: 'center' });
    const last = centred.shelves.at(-1)!;
    const a = centred.x[last.first]! - radii[last.first]! * centred.scale * (1 + opts.gap);
    const b = centred.x[last.first + last.count - 1]! + radii[last.first + last.count - 1]! * centred.scale * (1 + opts.gap);
    expect(a + b).toBeCloseTo(0, 5);
  });

  it('uses the room it is given: more shelves on a tall screen, bigger discs than one long row', () => {
    const radii = sizes(40, 9);
    const wide = shelfPack(radii, boxFor(2.2), opts);
    const tall = shelfPack(radii, boxFor(0.6), opts);
    expect(tall.shelves.length).toBeGreaterThan(wide.shelves.length);
    const oneRow = (2 * boxFor(1.6).halfW) / radii.reduce((a, r) => a + 2 * r * (1 + opts.gap), 0);
    expect(shelfPack(radii, boxFor(1.6), opts).scale).toBeGreaterThan(oneRow * 2);
  });

  it('prefers even shelves when the discs would be nearly as large', () => {
    const six = [32.6, 32.3, 32, 31.1, 31, 30.6];
    expect(shelfPack(six, boxFor(1.95), { gap: 0.1, band: 0.14, align: 'center' }).shelves.map((s) => s.count)).toEqual([3, 3]);
    expect(shelfPack(six, boxFor(0.65), { gap: 0.1, band: 0.14, align: 'center' }).shelves.map((s) => s.count)).toEqual([2, 2, 2]);
  });

  it('gives a disc a wider place when asked, without making its shelf any taller', () => {
    for (const aspect of [0.6, 1.6]) {
      const radii = sizes(24, 5);
      const box = boxFor(aspect);
      const plain = shelfPack(radii, box, opts);
      // Every third disc has something four of its own widths wide standing under it.
      const widths = radii.map((r, i) => (i % 3 === 0 ? r * 8 : 0));
      const packed = shelfPack(radii, box, { ...opts, widths });
      expect(packed.scale).toBeGreaterThan(0);
      expect(packed.scale).toBeLessThanOrEqual(plain.scale + 1e-9);
      for (const shelf of packed.shelves) {
        let tallest = 0;
        for (let i = shelf.first; i < shelf.first + shelf.count; i++) {
          const half = (Math.max(2 * radii[i]! * 1.1, widths[i]!) * packed.scale) / 2;
          // The whole place is inside the box, and the disc still stands on the shelf.
          expect(packed.x[i]! - half).toBeGreaterThanOrEqual(-box.halfW - 1e-6);
          expect(packed.x[i]! + half).toBeLessThanOrEqual(box.halfW + 1e-6);
          expect(packed.y[i]! - radii[i]! * packed.scale).toBeCloseTo(shelf.y, 5);
          tallest = Math.max(tallest, 2 * radii[i]! * 1.1 * packed.scale);
          // Neighbours' places do not overlap.
          if (i > shelf.first) {
            const before = (Math.max(2 * radii[i - 1]! * 1.1, widths[i - 1]!) * packed.scale) / 2;
            expect(packed.x[i]! - packed.x[i - 1]!).toBeGreaterThanOrEqual(half + before - 1e-6);
          }
        }
        // A shelf is as tall as its largest disc, however wide the places on it are.
        expect(shelf.height).toBeCloseTo(tallest, 5);
      }
    }
    // Widths that are not real numbers are taken as none asked for.
    const radii = sizes(9, 2);
    const odd = shelfPack(radii, boxFor(1.6), { ...opts, widths: [NaN, -4, Infinity, 0, 0, 0, 0, 0, 0] });
    expect(odd.x).toEqual(shelfPack(radii, boxFor(1.6), opts).x);
  });

  it('survives nothing, a disc of no size, and a box too short for its name bands', () => {
    expect(shelfPack([], boxFor(1), opts)).toMatchObject({ scale: 1, shelves: [] });
    const dot = shelfPack([0, 0, 3], boxFor(1), opts);
    expect([...dot.x, ...dot.y].every(Number.isFinite)).toBe(true);
    const cramped = shelfPack(sizes(12, 2), { halfW: 1, halfH: 0.04 }, opts);
    expect(cramped.scale).toBeGreaterThan(0);
    expect([...cramped.x, ...cramped.y].every(Number.isFinite)).toBe(true);
  });
});

describe('the projects arrangement', () => {
  const input = mapped(history(6000, 200, 9));
  const a = arrangeProjects(input, 1.6);
  const { islands } = projectIslands(input, 1.6);
  const counts = new Map<number, number>();
  for (let i = 0; i < input.n; i++) counts.set(input.project[i]!, (counts.get(input.project[i]!) ?? 0) + 1);

  it('is finite, inside its box, the same every time, and drawn as a cloud', () => {
    expectInsideBox(a, input.n);
    expect(arrangeProjects(input, 1.6).targets).toEqual(a.targets);
    expect(a.pitch).toBe(0);
    expect(a.faceOn).toBe(true);
  });

  it('gives every project with chunks one island, and no two islands touch', () => {
    expect(islands.map((island) => island.project).sort((x, y) => x - y)).toEqual([...counts.keys()].sort((x, y) => x - y));
    for (let i = 0; i < islands.length; i++) {
      expect(islands[i]!.count).toBe(counts.get(islands[i]!.project));
      for (let j = 0; j < i; j++) {
        const apart = Math.hypot(islands[i]!.x - islands[j]!.x, islands[i]!.y - islands[j]!.y);
        expect(apart).toBeGreaterThan(islands[i]!.radius + islands[j]!.radius);
      }
    }
  });

  it("makes an island's area follow its number of chunks, largest first", () => {
    const perChunk = islands.map((island) => island.radius ** 2 / island.count);
    for (const v of perChunk) expect(v).toBeCloseTo(perChunk[0]!, 8);
    // The corpus lists projects largest first, and the islands keep that order: top row, from the left.
    expect(islands.map((island) => island.project)).toEqual([...islands.map((island) => island.project)].sort((x, y) => x - y));
    expect(islands[0]!.y).toBeGreaterThanOrEqual(Math.max(...islands.map((island) => island.y)) - islands[0]!.radius);
    expect(islands[0]!.x).toBeLessThan(islands[1]!.x);
  });

  it('keeps every chunk on its own island, strays included', () => {
    const of = new Map(islands.map((island) => [island.project, island]));
    for (let i = 0; i < input.n; i++) {
      const island = of.get(input.project[i]!)!;
      const [x, y, z] = point(a, i);
      expect(Math.hypot(x - island.x, y - island.y)).toBeLessThanOrEqual(island.radius + 1e-6);
      // A lens, not a ball: seen from the front, depth must not carry a chunk out of its ring.
      expect(Math.abs(z)).toBeLessThanOrEqual(island.radius * 0.5 + 1e-6);
    }
  });

  it('keeps the shape each project has in the map: same bearings, same order outward', () => {
    const { centres } = projectIslands(input, 1.6);
    for (const island of islands.slice(0, 4)) {
      const rows: { was: number; now: number }[] = [];
      for (let i = 0; i < input.n; i++) {
        if (input.project[i] !== island.project) continue;
        const hx = input.home![i * 3]! - centres[island.project * 3]!;
        const hy = input.home![i * 3 + 1]! - centres[island.project * 3 + 1]!;
        const [x, y] = point(a, i);
        const dx = x - island.x;
        const dy = y - island.y;
        // The bearing from the island's centre is the bearing from the project's centre in the map.
        expect(dx * hy - dy * hx).toBeCloseTo(0, 4);
        expect(dx * hx + dy * hy).toBeGreaterThanOrEqual(0);
        rows.push({ was: Math.hypot(hx, hy), now: Math.hypot(dx, dy) });
      }
      rows.sort((p, q) => p.was - q.was);
      for (let k = 1; k < rows.length; k++) expect(rows[k]!.now).toBeGreaterThanOrEqual(rows[k - 1]!.now - 1e-6);
      // Most of the island is the shape itself, not chunks pressed against the shore.
      const onShore = rows.filter((r) => r.now > island.radius * 0.96).length;
      expect(onShore / rows.length).toBeLessThan(0.1);
      // It keeps some depth, so it still reads as a cloud when the view is turned.
      const depth = Array.from({ length: input.n }, (_, i) => (input.project[i] === island.project ? Math.abs(point(a, i)[2]) : 0));
      expect(Math.max(...depth)).toBeGreaterThan(island.radius * 0.05);
    }
  });

  it('names every island with its project and its count, under the island, and rings it', () => {
    const names = a.marks.filter((m) => m.kind === 'name');
    expect(names).toHaveLength(islands.length);
    expect(a.marks).toHaveLength(islands.length);
    for (const island of islands) {
      const mark = names.find((m) => m.project === island.project)!;
      expect(mark.text).toBe(`project-${island.project}`);
      expect(mark.note).toBe(island.count.toLocaleString('en-US'));
      expect(mark.anchor).toBe('middle');
      expect(mark.at[0]).toBeCloseTo(island.x, 5);
      expect(mark.at[1]).toBeLessThan(island.y - island.radius);
      // Nearer its own island than any other.
      const d = (other: (typeof islands)[number]) => Math.hypot(mark.at[0] - other.x, mark.at[1] - other.y) - other.radius;
      for (const other of islands) if (other !== island) expect(d(island)).toBeLessThan(d(other));
    }
    expect(a.lines.length).toBe(islands.length * 56 * 6);
  });

  it('reshapes for a phone without losing an island', () => {
    const phone = arrangeProjects(input, 0.6);
    expectInsideBox(phone, input.n);
    expect(phone.box.halfH).toBeGreaterThan(phone.box.halfW);
    expect(phone.marks).toHaveLength(islands.length);
    expect(projectIslands(input, 0.6).shelves.length).toBeGreaterThan(projectIslands(input, 2.2).shelves.length);
  });

  it('handles nothing, one chunk, an empty project, one huge project, and a history with no map', () => {
    const none = arrangeProjects({ n: 0, ts: new Uint32Array(0), project: new Uint32Array(0), projectNames: [], home: new Float32Array(0) }, 1.6);
    expectInsideBox(none, 0);
    expect(none.marks).toHaveLength(0);
    const one = arrangeProjects(mapped(history(1, 1, 1)), 1.6);
    expectInsideBox(one, 1);
    expect(one.marks).toHaveLength(1);
    // A project the corpus names but has no chunks for gets no island and no name.
    const gap = mapped(history(500, 60, 3));
    const skipped = arrangeProjects({ ...gap, projectNames: [...gap.projectNames, 'empty'] }, 1.6);
    expect(skipped.marks.map((m) => m.text)).not.toContain('empty');
    // One project a thousand times the size of another: both are still there.
    const skew = mapped(history(4000, 90, 2));
    const lone = Uint32Array.from(skew.project, (_, i) => (i < 4 ? 1 : 0));
    const lopsided = arrangeProjects({ ...skew, project: lone }, 1.6);
    expectInsideBox(lopsided, 4000);
    expect(lopsided.marks.map((m) => m.note)).toEqual(['3,996', '4']);
    // Without map places every chunk sits on its island's centre, which is still a picture.
    const bare = arrangeProjects(history(300, 30, 3), 1.6);
    expectInsideBox(bare, 300);
    expect(bare.marks).toHaveLength(3);
  });

  it('lets the name of a bigger island keep its place, and marks the group that is no project', () => {
    // Every name weighs what its island holds, so the names claim their room largest island first.
    expect(a.marks.map((m) => m.weight)).toEqual(islands.map((island) => island.count));
    const claimed = claimOrder(a.marks).map((i) => a.marks[i]!.weight!);
    expect(claimed).toEqual([...claimed].sort((p, q) => q - p));
    expect(a.marks.some((m) => m.leftover)).toBe(false);

    // The group that belongs to no project comes last whatever its size. Here it is the largest:
    // its name claims its room first, and it alone is marked as not being a project.
    const base = mapped(history(900, 60, 3));
    const sizes = new Map<number, number>();
    for (let i = 0; i < base.n; i++) sizes.set(base.project[i]!, (sizes.get(base.project[i]!) ?? 0) + 1);
    const small = [...sizes.entries()].sort((p, q) => p[1] - q[1])[0]![0];
    const last = base.projectNames.length;
    const withLeftover = { ...base, project: Uint32Array.from(base.project, (p) => (p === small ? p : last)), projectNames: [...base.projectNames, 'Unsorted'], unsorted: last };
    const b = arrangeProjects(withLeftover, 0.6);
    expect(b.marks.map((m) => m.text)).toEqual([`project-${small}`, 'Unsorted']);
    expect(b.marks.map((m) => m.leftover ?? false)).toEqual([false, true]);
    expect(claimOrder(b.marks)).toEqual([1, 0]);
  });
});

describe('the order in which marks claim their room', () => {
  const mark = (text: string, weight?: number) => ({ text, at: [0, 0, 0] as [number, number, number], kind: 'name' as const, anchor: 'middle' as const, ...(weight === undefined ? {} : { weight }) });

  it('is the order given when nothing is weighted', () => {
    expect(claimOrder([mark('a'), mark('b'), mark('c')])).toEqual([0, 1, 2]);
    expect(claimOrder([])).toEqual([]);
  });

  it('puts heavier marks first, equal ones in the order given, and unweighted ones before all', () => {
    expect(claimOrder([mark('a', 3), mark('b', 9), mark('c', 3), mark('d', 20)])).toEqual([3, 1, 0, 2]);
    expect(claimOrder([mark('a', 3), mark('tick'), mark('b', 9)])).toEqual([1, 2, 0]);
  });
});

describe('room for the names under the islands', () => {
  // Three large projects and a dozen small ones with long names: side by side, the small islands
  // are far narrower than what is written under them.
  const sizes = [3800, 1400, 650, 90, 80, 70, 60, 50, 45, 40, 35, 30, 28, 26, 24];
  const projectNames = sizes.map((_, i) => (i < 3 ? `big-${i}` : `a-small-project-${i}`));
  const project = Uint32Array.from(sizes.flatMap((c, p) => new Array<number>(c).fill(p)));
  const n = project.length;
  const input = mapped({ n, ts: Uint32Array.from({ length: n }, (_, i) => START + i * 60), project, projectNames });
  const written = (p: number, lettering: { letter: number; pad: number }) => (projectNames[p]!.length + sizes[p]!.toLocaleString('en-US').length) * lettering.letter + lettering.pad;
  /** How many neighbouring names on a shelf would run into each other. */
  const clashes = (aspect: number, lettering: { letter: number; pad: number }, used?: { letter: number; pad: number }) => {
    const { islands, shelves } = projectIslands(input, aspect, used);
    let count = 0;
    for (const shelf of shelves) {
      for (let k = shelf.first + 1; k < shelf.first + shelf.count; k++) {
        const a = islands[k - 1]!;
        const b = islands[k]!;
        if (b.x - a.x < ((written(a.project, lettering) + written(b.project, lettering)) / 2) * 0.97) count++;
      }
    }
    return count;
  };

  it('gives every island a place as wide as its name, on a wide screen and on a phone', () => {
    for (const [aspect, lettering] of [
      [1.6, { letter: 0.033, pad: 0.14 }],
      [0.7, { letter: 0.055, pad: 0.23 }],
    ] as const) {
      // Packed by size alone, the small islands' names collide.
      expect(clashes(aspect, lettering)).toBeGreaterThan(3);
      expect(clashes(aspect, lettering, lettering)).toBe(0);
      const a = arrangeProjects(input, aspect, lettering);
      expectInsideBox(a, n);
      const { islands } = projectIslands(input, aspect, lettering);
      expect(islands).toHaveLength(sizes.length);
      for (const island of islands) {
        // An island and what is written under it both stay inside the box (the name to within a hundredth of itself).
        const half = Math.max(island.radius, (written(island.project, lettering) / 2) * 0.98);
        expect(Math.abs(island.x) + half).toBeLessThanOrEqual(a.box.halfW + 1e-6);
      }
      for (let i = 0; i < islands.length; i++) {
        for (let j = i + 1; j < islands.length; j++) {
          expect(Math.hypot(islands[i]!.x - islands[j]!.x, islands[i]!.y - islands[j]!.y)).toBeGreaterThan(islands[i]!.radius + islands[j]!.radius);
        }
      }
    }
  });

  it('keeps area in step with count, and costs the islands some size but not most of it', () => {
    const lettering = { letter: 0.055, pad: 0.23 };
    const open = projectIslands(input, 0.7).islands;
    const named = projectIslands(input, 0.7, lettering).islands;
    const ratio = named[0]!.radius / open[0]!.radius;
    expect(ratio).toBeLessThan(1);
    expect(ratio).toBeGreaterThanOrEqual(0.5);
    for (const island of named) expect(island.radius / Math.sqrt(island.count)).toBeCloseTo(named[0]!.radius / Math.sqrt(named[0]!.count), 9);
  });

  it('changes nothing when names need no room or their size is unknown', () => {
    const plain = arrangeProjects(input, 1.6).targets;
    expect(arrangeProjects(input, 1.6, { letter: 0, pad: 0 }).targets).toEqual(plain);
    expect(arrangeProjects(input, 1.6, { letter: 1e-7, pad: 0 }).targets).toEqual(plain);
    expect(arrangeProjects(input, 1.6, undefined).targets).toEqual(plain);
  });

  it('survives names too long for any shelf, and more names than a phone has room for', () => {
    // Letters so large that every name is wider than the box.
    const huge = arrangeProjects(input, 0.6, { letter: 0.5, pad: 1 });
    expectInsideBox(huge, n);
    const many = 60;
    const crowd = mapped({
      n: many * 20,
      ts: Uint32Array.from({ length: many * 20 }, (_, i) => START + i * 60),
      project: Uint32Array.from({ length: many * 20 }, (_, i) => i % many),
      projectNames: Array.from({ length: many }, (_, i) => `one-of-very-many-projects-${i}`),
    });
    const lettering = { letter: 0.055, pad: 0.23 };
    const a = arrangeProjects(crowd, 0.6, lettering);
    expectInsideBox(a, many * 20);
    const open = projectIslands(crowd, 0.6).islands[0]!.radius;
    const named = projectIslands(crowd, 0.6, lettering).islands[0]!.radius;
    expect(named).toBeGreaterThanOrEqual(open * 0.5 - 1e-9);
    expect(named).toBeGreaterThan(0);
  });
});

/**
 * The same history cut into conversations. Lengths are very uneven, as real ones are: most are a
 * few chunks, a few run to hundreds. Conversations overlap in time, so their chunks interleave.
 */
function talked(input: ArrangeInput, sessions: number, seed = 5): ArrangeInput {
  const rand = rng(seed);
  const weight = Array.from({ length: sessions }, () => 0.02 + rand() ** 6);
  const raw = Array.from({ length: input.n }, (_, i) => {
    // At any moment a handful of conversations are open, and the heavy ones get most of the chunks.
    const newest = Math.min(sessions - 1, Math.floor((i / Math.max(1, input.n)) * sessions));
    const oldest = Math.max(0, newest - 5);
    let total = 0;
    for (let s = oldest; s <= newest; s++) total += weight[s]!;
    let pick = rand() * total;
    for (let s = oldest; s <= newest; s++) {
      pick -= weight[s]!;
      if (pick <= 0) return s;
    }
    return newest;
  });
  // Number them in order of first appearance, as the viewer's data does.
  const seen = new Map<number, number>();
  const session = Uint32Array.from(raw, (s) => {
    if (!seen.has(s)) seen.set(s, seen.size);
    return seen.get(s)!;
  });
  return { ...input, session };
}

describe('the sessions arrangement', () => {
  const input = talked(history(6000, 200, 5), 240);
  const a = arrangeSessions(input, 1.6);
  const discs = sessionDiscs(input);
  const centres = () => {
    // A disc's own centre is not in the arrangement; recover it from its first chunk and the rule for seat 0.
    const step = a.pitch / Math.sqrt(Math.PI);
    return Array.from(discs.first, (i) => [point(a, i)[0] - step * Math.sqrt(0.5), point(a, i)[1]] as const);
  };

  it('groups chunks into conversations in the order they began', () => {
    expect(discs.count.reduce((x, c) => x + c, 0)).toBe(input.n);
    for (let d = 1; d < discs.first.length; d++) expect(discs.first[d]!).toBeGreaterThan(discs.first[d - 1]!);
    // Inside a conversation the seats count up in the order things were said.
    const next = new Uint32Array(discs.count.length);
    for (let i = 0; i < input.n; i++) expect(discs.seat[i]).toBe(next[discs.discOf[i]!]!++);
    // The fixture is as uneven as it claims.
    const sorted = [...discs.count].sort((x, y) => x - y);
    expect(sorted.at(-1)!).toBeGreaterThan(sorted[Math.floor(sorted.length / 2)]! * 10);
  });

  it('is flat, finite, inside its box and the same every time', () => {
    expectInsideBox(a, input.n);
    for (let i = 0; i < input.n; i++) expect(point(a, i)[2]).toBe(0);
    expect(arrangeSessions(input, 1.6).targets).toEqual(a.targets);
    expect(a.faceOn).toBe(true);
    expect(a.pitch).toBeGreaterThan(0);
  });

  it('gives every chunk the same room, so a disc\'s area is its conversation\'s length', () => {
    const step = a.pitch / Math.sqrt(Math.PI);
    const c = centres();
    for (let i = 0; i < input.n; i += 7) {
      const d = discs.discOf[i]!;
      const r = Math.hypot(point(a, i)[0] - c[d]![0], point(a, i)[1] - c[d]![1]);
      // Seat k sits at step * sqrt(k + 0.5): the disc out to seat k holds k chunks.
      expect(r).toBeCloseTo(step * Math.sqrt(discs.seat[i]! + 0.5), 5);
      expect(r).toBeLessThan(step * Math.sqrt(discs.count[d]!));
    }
    // No two chunks of one conversation share a spot, even in the longest.
    const longest = discs.count.indexOf(Math.max(...discs.count));
    const spots = new Set<string>();
    for (let i = 0; i < input.n; i++) if (discs.discOf[i] === longest) spots.add(`${point(a, i)[0].toFixed(5)},${point(a, i)[1].toFixed(5)}`);
    expect(spots.size).toBe(discs.count[longest]);
  });

  it('fills a disc from the centre outward in the order things were said', () => {
    const c = centres();
    const last = new Float64Array(discs.count.length).fill(-1);
    for (let i = 0; i < input.n; i++) {
      const d = discs.discOf[i]!;
      const r = Math.hypot(point(a, i)[0] - c[d]![0], point(a, i)[1] - c[d]![1]);
      expect(r).toBeGreaterThan(last[d]!);
      last[d] = r;
    }
  });

  it('keeps the discs apart and in reading order by date', () => {
    const step = a.pitch / Math.sqrt(Math.PI);
    const c = centres();
    const radius = (d: number) => step * Math.sqrt(discs.count[d]!);
    for (let d = 0; d < c.length; d++) {
      for (let e = 0; e < d; e++) expect(Math.hypot(c[d]![0] - c[e]![0], c[d]![1] - c[e]![1])).toBeGreaterThan(radius(d) + radius(e));
    }
    // Along a row a later conversation is further right; a new row starts lower and back at the left.
    let rows = 1;
    for (let d = 1; d < c.length; d++) {
      const sameRow = Math.abs(c[d]![1] - radius(d) - (c[d - 1]![1] - radius(d - 1))) < 1e-6;
      if (sameRow) expect(c[d]![0]).toBeGreaterThan(c[d - 1]![0]);
      else {
        rows++;
        expect(c[d]![1] - radius(d)).toBeLessThan(c[d - 1]![1] - radius(d - 1));
        expect(c[d]![0]).toBeLessThan(c[d - 1]![0]);
      }
    }
    expect(rows).toBeGreaterThan(2);
    expect(a.lines.length).toBe(rows * 6);
    expect(a.marks).toHaveLength(rows);
  });

  it('dates every row at its left end, naming the year once', () => {
    const texts = a.marks.map((m) => m.text);
    expect(texts[0]).toMatch(/^[A-Z][a-z]{2} \d{1,2}, 2026$/);
    for (const text of texts.slice(1)) expect(text).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
    for (const [k, m] of a.marks.entries()) {
      expect(m.kind).toBe('tick');
      expect(m.anchor).toBe('end');
      // Left of every chunk, and level with the row it dates.
      expect(m.at[0]).toBeLessThan(Math.min(...Array.from({ length: input.n }, (_, i) => point(a, i)[0])));
      expect(m.at[1]).toBeGreaterThan(a.lines[k * 6 + 1]!);
      if (k > 0) expect(m.at[1]).toBeLessThan(a.marks[k - 1]!.at[1]);
    }
    // A history that crosses New Year names the new year where it starts.
    const long = talked(history(3000, 500, 3), 90);
    const years = arrangeSessions(long, 1.6).marks.map((m) => m.text).filter((t) => /\d{4}$/.test(t));
    expect(years.map((t) => t.slice(-4))).toEqual(['2026', '2027']);
  });

  it('reshapes for a phone: more rows, nothing lost', () => {
    const phone = arrangeSessions(input, 0.6);
    expectInsideBox(phone, input.n);
    expect(phone.marks.length).toBeGreaterThan(a.marks.length);
  });

  it('handles nothing, one chunk, one long conversation, and a history with no conversations marked', () => {
    const none = arrangeSessions({ n: 0, ts: new Uint32Array(0), project: new Uint32Array(0), projectNames: [], session: new Uint32Array(0) }, 1.6);
    expectInsideBox(none, 0);
    expect(none.marks).toHaveLength(0);
    expect(none.pitch).toBeGreaterThan(0);
    const one = arrangeSessions({ ...history(1, 1, 1), session: Uint32Array.of(0) }, 1.6);
    expectInsideBox(one, 1);
    expect(one.marks).toHaveLength(1);
    // Without the buffer the whole history is one conversation: one disc, still a picture.
    const bare = arrangeSessions(history(800, 30, 2), 1.6);
    expectInsideBox(bare, 800);
    expect(bare.marks).toHaveLength(1);
    // One conversation of thousands beside many of one chunk each.
    const base = history(3000, 60, 2);
    const lopsided = arrangeSessions({ ...base, session: Uint32Array.from({ length: 3000 }, (_, i) => (i < 200 ? i : 200)) }, 1.6);
    expectInsideBox(lopsided, 3000);
    expect(lopsided.pitch).toBeGreaterThan(0.005);
  });
});

describe('the around arrangement', () => {
  const input = mapped(history(4000, 120, 6));
  const focus = 1234;
  // Likeness falls with distance on the invented map, with some noise, and a few chunks are very unlike.
  const rand = rng(21);
  const sims = Float32Array.from({ length: input.n }, (_, i) => {
    if (i === focus) return 1;
    const d = Math.hypot(input.home![i * 3]! - input.home![focus * 3]!, input.home![i * 3 + 1]! - input.home![focus * 3 + 1]!);
    return Math.max(-0.2, 0.9 - 0.12 * d + (rand() - 0.5) * 0.1);
  });
  const around = { focus, sims };
  const a = arrangeAround(input, 1.6, around);
  const radius = (i: number) => Math.hypot(point(a, i)[0], point(a, i)[1]);

  it('is flat, finite, round, the same every time, and puts the chosen chunk in the middle', () => {
    expectInsideBox(a, input.n);
    expect(a.box.halfW).toBe(a.box.halfH);
    expect(arrangeAround(input, 0.6, around).box).toEqual(a.box);
    expect(arrangeAround(input, 1.6, around).targets).toEqual(a.targets);
    expect(point(a, focus)).toEqual([0, 0, 0]);
    for (let i = 0; i < input.n; i++) expect(point(a, i)[2]).toBe(0);
    expect(a.faceOn).toBe(true);
    expect(a.pitch).toBeGreaterThan(0);
  });

  it('puts the more alike nearer the centre, on one straight scale', () => {
    const scale = aroundScale(input.n, around);
    const order = Array.from({ length: input.n }, (_, i) => i).filter((i) => i !== focus).sort((x, y) => sims[y]! - sims[x]!);
    for (let k = 1; k < order.length; k++) expect(radius(order[k]!)).toBeGreaterThanOrEqual(radius(order[k - 1]!) - 1e-6);
    // The nearest sits at the inner edge, clear of the centre; the least alike fiftieth share the rim.
    expect(radius(order[0]!)).toBeCloseTo(AROUND.inner, 5);
    expect(scale.near).toBeCloseTo(sims[order[0]!]!, 6);
    const onRim = order.filter((i) => radius(i) > AROUND.rim - 1e-6).length;
    expect(onRim).toBeGreaterThan(order.length * 0.015);
    expect(onRim).toBeLessThan(order.length * 0.03);
    for (const i of order) expect(radius(i)).toBeLessThanOrEqual(AROUND.rim + 1e-6);
    // Straight: halfway in similarity is halfway out.
    const mid = (scale.near + scale.far) / 2;
    expect(scale.radius(mid)).toBeCloseTo((AROUND.inner + AROUND.rim) / 2, 6);
  });

  it('keeps each chunk in the direction it lies in on the map', () => {
    for (let i = 0; i < input.n; i += 13) {
      if (i === focus) continue;
      const hx = input.home![i * 3]! - input.home![focus * 3]!;
      const hy = input.home![i * 3 + 1]! - input.home![focus * 3 + 1]!;
      const [x, y] = point(a, i);
      expect(x * hy - y * hx).toBeCloseTo(0, 4);
      expect(x * hx + y * hy).toBeGreaterThan(0);
    }
  });

  it('rings round similarity values, highest innermost, and labels the rim', () => {
    expect(ringLevels(0.83, 0.05)).toEqual([0.8, 0.6, 0.4, 0.2]);
    expect(ringLevels(0.42, 0.31)).toEqual([0.4, 0.35]);
    expect(ringLevels(0.42, 0.33)).toEqual([0.4, 0.38, 0.36, 0.34]);
    expect(ringLevels(0.5, 0.5)).toEqual([]);
    expect(ringLevels(0.2, 0.9)).toEqual([]);
    const scale = aroundScale(input.n, around);
    const levels = ringLevels(scale.near, scale.far);
    expect(levels.length).toBeGreaterThan(1);
    expect(a.marks).toHaveLength(levels.length + 1);
    expect(a.lines.length).toBe((levels.length + 1) * 96 * 6);
    let last = 0;
    for (const [k, level] of levels.entries()) {
      const m = a.marks[k]!;
      expect(m.text).toBe(level.toFixed(2));
      expect(m.kind).toBe('tick');
      expect(Math.hypot(m.at[0], m.at[1])).toBeCloseTo(scale.radius(level), 5);
      expect(Math.hypot(m.at[0], m.at[1])).toBeGreaterThan(last);
      last = Math.hypot(m.at[0], m.at[1]);
    }
    expect(a.marks.at(-1)!.text).toBe(`${scale.far.toFixed(2)} or less`);
    expect(Math.hypot(a.marks.at(-1)!.at[0], a.marks.at(-1)!.at[1])).toBeCloseTo(AROUND.rim, 5);
  });

  it('writes the ring values along the direction with the fewest chunks', () => {
    const spoke = quietBearing(a.targets, input.n, focus);
    for (const m of a.marks) expect(Math.atan2(m.at[1], m.at[0])).toBeCloseTo(spoke, 5);
    // No other of the 24 directions has fewer chunks within its slice.
    const within = (bearing: number) => {
      let c = 0;
      for (let i = 0; i < input.n; i++) {
        if (i === focus) continue;
        const d = Math.atan2(point(a, i)[1], point(a, i)[0]) - bearing;
        if (Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < Math.PI / 24) c++;
      }
      return c;
    };
    const quiet = within(spoke);
    for (let s = 0; s < 24; s++) expect(quiet).toBeLessThanOrEqual(within(-Math.PI + ((s + 0.5) / 24) * 2 * Math.PI) + 1);
    // With nothing to avoid, the values go straight up, give or take half a slice.
    const up = quietBearing(new Float32Array(0), 0, -1);
    expect(Math.abs(up - Math.PI / 2)).toBeLessThanOrEqual(Math.PI / 24 + 1e-9);
  });

  it('handles one chunk, no map, broken numbers and everything equally alike', () => {
    const one = arrangeAround({ ...history(1, 1, 1), home: new Float32Array(3) }, 1.6, { focus: 0, sims: Float32Array.of(1) });
    expectInsideBox(one, 1);
    expect(one.marks).toHaveLength(0);
    // No map: nothing to take a direction from, so chunks are fanned out, not stacked on one line.
    const bare = arrangeAround(history(200, 30, 2), 1.6, { focus: 3, sims: Float32Array.from({ length: 200 }, (_, i) => 1 - i / 400) });
    expectInsideBox(bare, 200);
    expect(new Set(Array.from({ length: 200 }, (_, i) => Math.atan2(point(bare, i)[1], point(bare, i)[0]).toFixed(2))).size).toBeGreaterThan(100);
    // A number that is not a number counts as not alike at all.
    const broken = arrangeAround(input, 1.6, { focus, sims: Float32Array.from(sims, (v, i) => (i % 50 === 0 && i !== focus ? NaN : v)) });
    expectInsideBox(broken, input.n);
    // Everything equally alike: no scale to draw, and still a finite picture.
    const same = arrangeAround(input, 1.6, { focus, sims: new Float32Array(input.n).fill(0.5) });
    expectInsideBox(same, input.n);
    expect(same.marks.map((m) => m.text)).toEqual(['0.50 or less']);
  });
});

describe('the clock arrangement', () => {
  const input = history(4000, 120, 3);
  const HOUR = 3600;
  /** How far round the dial a chunk sits, as an hour of the day: 0 at the top, clockwise. */
  const hourAt = (a: Arrangement, i: number) => {
    const [x, y] = point(a, i);
    return (((Math.atan2(x, y) / (2 * Math.PI)) * 24) % 24 + 24) % 24;
  };
  const radiusAt = (a: Arrangement, i: number) => Math.hypot(point(a, i)[0], point(a, i)[1]);
  /** The gap between two hours of the day, the short way round. */
  const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 24 - Math.abs(a - b));

  it('reads the hour of a moment in Greenwich, never reaching 24', () => {
    expect(utcHour(START)).toBe(0);
    expect(utcHour(START + 13.5 * HOUR)).toBeCloseTo(13.5, 9);
    expect(utcHour(START + DAY - 1)).toBeLessThan(24);
    expect(utcHour(-HOUR)).toBeCloseTo(23, 9); // before 1970 still has a time of day
  });

  it('cuts the dial into seats a point wide and a point deep, several to a chunk', () => {
    for (const n of [0, 1, 300, 4000, 40_000, 400_000]) {
      const dial = clockDial(n);
      let seats = 0;
      for (let j = 0; j < dial.rings; j++) {
        expect(dial.radius(j)).toBeGreaterThan(CLOCK.hole);
        expect(dial.radius(j)).toBeLessThan(CLOCK.rim);
        expect((2 * Math.PI * dial.radius(j)) / dial.seats(j)).toBeGreaterThanOrEqual(dial.pitch - 1e-9);
        seats += dial.seats(j);
      }
      expect((CLOCK.rim - CLOCK.hole) / dial.rings).toBeGreaterThanOrEqual(dial.pitch - 1e-9);
      if (n <= 40_000) expect(seats).toBeGreaterThan(n * 3);
    }
  });

  it('is flat, finite, round, the same every time, and sized for its own points', () => {
    const a = arrangeClock(input, 1.6);
    expectInsideBox(a, input.n);
    expect(a.faceOn).toBe(true);
    expect(a.pitch).toBeGreaterThan(0);
    expect(a.box.halfW).toBe(a.box.halfH);
    expect(arrangeClock(input, 0.6).box).toEqual(a.box); // a dial is round on a phone too
    expect(Array.from(arrangeClock(input, 1.6).targets)).toEqual(Array.from(a.targets));
    for (let i = 0; i < input.n; i++) {
      expect(point(a, i)[2]).toBe(0);
      expect(radiusAt(a, i)).toBeGreaterThan(CLOCK.hole);
      expect(radiusAt(a, i)).toBeLessThan(CLOCK.rim);
    }
  });

  it('gives no two chunks the same seat', () => {
    const a = arrangeClock(input, 1.6);
    const seats = new Set(Array.from({ length: input.n }, (_, i) => `${point(a, i)[0].toFixed(5)},${point(a, i)[1].toFixed(5)}`));
    expect(seats.size).toBe(input.n);
  });

  it('puts the time of day round the dial and the date outward, when there is room', () => {
    // One chunk a day at a different time each day: nothing ever has to give way.
    const rand = rng(3);
    const ts = Uint32Array.from({ length: 90 }, (_, day) => START + day * DAY + Math.floor(rand() * DAY));
    const sparse: ArrangeInput = { n: 90, ts, project: new Uint32Array(90), projectNames: ['only'] };
    const a = arrangeClock(sparse, 1.6);
    const dial = clockDial(90);
    for (let i = 0; i < 90; i++) {
      const r = radiusAt(a, i);
      // Within half a seat of its hour, and within half a ring of its date.
      expect(apart(hourAt(a, i), utcHour(ts[i]!)) * ((2 * Math.PI * r) / 24)).toBeLessThanOrEqual(dial.pitch * 0.6);
      expect(Math.abs(r - clockRadius(ts[i]!, ts[0]!, ts[89]!))).toBeLessThanOrEqual(((CLOCK.rim - CLOCK.hole) / dial.rings) * 0.5 + 1e-6);
      if (i > 0) expect(r).toBeGreaterThanOrEqual(radiusAt(a, i - 1) - 1e-6);
    }
  });

  it('thickens a busy sitting where it is, without moving it round the dial or across the months', () => {
    // 400 chunks in one hour, in the middle of an otherwise ordinary history.
    const at = START + 60 * DAY + 14 * HOUR;
    const burst = Array.from({ length: 400 }, (_, i) => at + i * 9);
    const ts = Uint32Array.from([...Array.from(input.ts as Uint32Array), ...burst].sort((p, q) => p - q));
    const busy: ArrangeInput = { n: ts.length, ts, project: new Uint32Array(ts.length), projectNames: ['only'] };
    const a = arrangeClock(busy, 1.6);
    const seats = new Set(Array.from({ length: busy.n }, (_, i) => `${point(a, i)[0].toFixed(5)},${point(a, i)[1].toFixed(5)}`));
    expect(seats.size).toBe(busy.n);
    const radii = new Set<string>();
    for (let i = 0; i < busy.n; i++) {
      if (ts[i]! < at || ts[i]! >= at + HOUR) continue;
      // A tenth of this small history in one hour is a blob some twenty seats across: still the
      // early afternoon, still about the middle of the four months.
      expect(apart(hourAt(a, i), utcHour(ts[i]!))).toBeLessThan(1);
      expect(Math.abs(radiusAt(a, i) - clockRadius(ts[i]!, ts[0]!, ts[busy.n - 1]!))).toBeLessThan(0.2);
      radii.add(radiusAt(a, i).toFixed(4));
    }
    expect(radii.size).toBeGreaterThan(2); // more than one ring deep: the arc got thicker
  });

  it('turns with the clock it is given', () => {
    const noon: ArrangeInput = { n: 1, ts: Uint32Array.of(START + 12 * HOUR), project: Uint32Array.of(0), projectNames: ['only'] };
    expect(hourAt(arrangeClock(noon, 1.6), 0)).toBeCloseTo(12, 0);
    // The same moment read by a clock six hours ahead is six in the evening: a quarter turn on.
    const ahead = arrangeClock({ ...noon, hourOf: (t) => (utcHour(t) + 6) % 24 }, 1.6);
    expect(hourAt(ahead, 0)).toBeCloseTo(18, 0);
    expect(point(ahead, 0)[0]).toBeLessThan(0); // 18h is on the left
  });

  it('names the quarters of the day outside the rim and rings the months', () => {
    const a = arrangeClock(input, 1.6);
    const at = (text: string) => a.marks.find((m) => m.text === text)!.at;
    expect(at('0h')[1]).toBeGreaterThan(CLOCK.rim);
    expect(at('12h')[1]).toBeLessThan(-CLOCK.rim);
    expect(at('6h')[0]).toBeGreaterThan(CLOCK.rim);
    expect(at('18h')[0]).toBeLessThan(-CLOCK.rim);
    for (const m of a.marks) {
      expect(m.kind).toBe('tick');
      expect(Math.abs(m.at[0])).toBeLessThanOrEqual(a.box.halfW);
      expect(Math.abs(m.at[1])).toBeLessThanOrEqual(a.box.halfH);
    }
    // Four months of history: a ring for each month that begins inside it, later ones further out.
    const dates = a.marks.filter((m) => !/^\d+h$/.test(m.text));
    expect(dates.length).toBeGreaterThanOrEqual(3);
    const radii = dates.map((m) => Math.hypot(m.at[0], m.at[1]));
    for (const [i, r] of radii.entries()) {
      expect(r).toBeGreaterThan(CLOCK.hole);
      expect(r).toBeLessThan(CLOCK.rim);
      if (i > 0) expect(r).toBeGreaterThan(radii[i - 1]!);
    }
  });

  it('handles nothing, one chunk, and far more said in one second than a spoke can seat', () => {
    const none = arrangeClock(history(0, 1, 1), 1.6);
    expectInsideBox(none, 0);
    expect(none.marks.map((m) => m.text)).toEqual(['0h', '6h', '12h', '18h']);
    expectInsideBox(arrangeClock(history(1, 1, 1), 1.6), 1);
    const at = Uint32Array.from({ length: 600 }, () => START + 9 * HOUR);
    const once = arrangeClock({ n: 600, ts: at, project: new Uint32Array(600), projectNames: ['only'] }, 1.6);
    expectInsideBox(once, 600);
    expect(new Set(Array.from({ length: 600 }, (_, i) => `${point(once, i)[0].toFixed(5)},${point(once, i)[1].toFixed(5)}`)).size).toBe(600);
    // More than every seat in reach: the rest share, and the picture is still finite.
    expectInsideBox(arrangeClock({ n: 6000, ts: Uint32Array.from({ length: 6000 }, () => START), project: new Uint32Array(6000), projectNames: ['only'] }, 1.6), 6000);
  });
});

describe('the flat sheet a cloud is widest along', () => {
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

  it('finds the two widest directions of a slab, widest first, at right angles', () => {
    // Wide along x, half as wide along z, thin along y.
    const rand = rng(5);
    const slab = Float32Array.from({ length: 900 }, (_, k) => (rand() - 0.5) * [8, 0.4, 4][k % 3]! + [3, -2, 7][k % 3]!);
    const plane = widestPlane(slab, 300);
    expect(plane.centre[0]).toBeCloseTo(3, 0);
    expect(plane.centre[1]).toBeCloseTo(-2, 0);
    expect(plane.centre[2]).toBeCloseTo(7, 0);
    expect(plane.u[0]).toBeGreaterThan(0.98);
    expect(plane.v[2]).toBeGreaterThan(0.98);
    expect(dot(plane.u, plane.u)).toBeCloseTo(1, 9);
    expect(dot(plane.v, plane.v)).toBeCloseTo(1, 9);
    expect(dot(plane.u, plane.v)).toBeCloseTo(0, 9);
  });

  it('finds a slab that is not lined up with any axis', () => {
    // The same slab turned an eighth of a turn about z and then about x.
    const rand = rng(5);
    const c = Math.SQRT1_2;
    const turned = new Float32Array(900);
    for (let i = 0; i < 300; i++) {
      const [x, y, z] = [(rand() - 0.5) * 8, (rand() - 0.5) * 0.4, (rand() - 0.5) * 4];
      const [x1, y1] = [c * x - c * y, c * x + c * y];
      turned.set([x1, c * y1 - c * z, c * y1 + c * z], i * 3);
    }
    const plane = widestPlane(turned, 300);
    // The long way was x, which the turns took to (c, c*c, c*c); the thin way was y, to (-c, c*c, c*c).
    expect(Math.abs(dot(plane.u, [c, 0.5, 0.5]))).toBeGreaterThan(0.98);
    expect(Math.abs(dot(plane.u, [-c, 0.5, 0.5]))).toBeLessThan(0.1);
    expect(Math.abs(dot(plane.v, [-c, 0.5, 0.5]))).toBeLessThan(0.1);
    expect(dot(plane.u, plane.v)).toBeCloseTo(0, 9);
  });

  it('is the same every time, never a mirror image, and survives nothing, one point and a ball', () => {
    const input = mapped(history(500, 60, 3));
    expect(widestPlane(input.home!, 500)).toEqual(widestPlane(input.home!, 500));
    for (const d of [widestPlane(input.home!, 500).u, widestPlane(input.home!, 500).v]) expect(Math.max(...d)).toBeGreaterThanOrEqual(Math.max(...d.map((x) => -x)));
    expect(widestPlane(new Float32Array(0), 0)).toEqual({ centre: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] });
    expect(widestPlane(Float32Array.of(4, 5, 6), 1)).toEqual({ centre: [4, 5, 6], u: [1, 0, 0], v: [0, 1, 0] });
    // Equally wide every way: nothing to choose between, so it is not turned at all.
    const ball = widestPlane(Float32Array.of(1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1), 6);
    expect(ball.u).toEqual([1, 0, 0]);
    expect(ball.v).toEqual([0, 1, 0]);
  });
});

describe('the strata arrangement', () => {
  const input = mapped(history(3000, 150, 4));
  const ground = (a: Arrangement, i: number) => Math.hypot(point(a, i)[0], point(a, i)[2]);

  it('has depth, is finite, inside its box, the same every time, and drawn as a cloud from a little above', () => {
    const a = arrangeStrata(input, 1.6);
    expectInsideBox(a, input.n);
    expect(a.faceOn).toBe(false);
    expect(a.pitch).toBe(0);
    expect(a.box.halfD).toBe(a.box.halfW);
    expect(a.view?.phi).toBe(STRATA.phi);
    expect(a.view!.phi!).toBeGreaterThan(0.8); // from above, but nowhere near straight down
    expect(a.view!.phi!).toBeLessThan(Math.PI / 2);
    expect(Array.from(arrangeStrata(input, 1.6).targets)).toEqual(Array.from(a.targets));
    // It really does use the depth: a flat sheet standing up would not be strata.
    let deep = 0;
    for (let i = 0; i < input.n; i++) deep = Math.max(deep, Math.abs(point(a, i)[2]));
    expect(deep).toBeGreaterThan(a.box.halfD! * 0.5);
  });

  it('raises the date through it: the oldest chunk on the floor, the newest on top', () => {
    const a = arrangeStrata(input, 1.6);
    expect(point(a, 0)[1]).toBeCloseTo(-a.box.halfH, 5);
    expect(point(a, input.n - 1)[1]).toBeCloseTo(a.box.halfH, 5);
    for (let i = 1; i < input.n; i++) expect(point(a, i)[1]).toBeGreaterThanOrEqual(point(a, i - 1)[1]);
    // Height is the date and nothing else: half way through the months is half way up.
    const t0 = input.ts[0]!;
    const span = input.ts[input.n - 1]! - t0;
    for (let i = 0; i < input.n; i += 97) expect(point(a, i)[1]).toBeCloseTo(-a.box.halfH + 2 * a.box.halfH * ((input.ts[i]! - t0) / span), 4);
  });

  it('lays the map flat without bending it: distances on the floor are the map\'s, to one scale', () => {
    const a = arrangeStrata(input, 1.6);
    const plane = widestPlane(input.home!, input.n);
    const flat = (i: number) => {
      const d = [0, 1, 2].map((k) => input.home![i * 3 + k]! - plane.centre[k]!);
      return [d[0]! * plane.u[0] + d[1]! * plane.u[1] + d[2]! * plane.u[2], d[0]! * plane.v[0] + d[1]! * plane.v[1] + d[2]! * plane.v[2]] as const;
    };
    const body = Array.from({ length: input.n }, (_, i) => i).filter((i) => ground(a, i) < a.box.halfW * 0.8);
    expect(body.length).toBeGreaterThan(input.n * 0.9);
    const ratios: number[] = [];
    for (let k = 0; k + 1 < body.length; k += 37) {
      const [i, j] = [body[k]!, body[k + 1]!];
      const onMap = Math.hypot(flat(i)[0] - flat(j)[0], flat(i)[1] - flat(j)[1]);
      const onFloor = Math.hypot(point(a, i)[0] - point(a, j)[0], point(a, i)[2] - point(a, j)[2]);
      if (onMap > 1e-3) ratios.push(onFloor / onMap);
    }
    expect(ratios.length).toBeGreaterThan(20);
    for (const r of ratios) expect(r).toBeCloseTo(ratios[0]!, 4);
  });

  it('pulls the few far strays in to just beyond the body, in the direction they lay', () => {
    const a = arrangeStrata(input, 1.6);
    const reach = Array.from({ length: input.n }, (_, i) => ground(a, i)).sort((p, q) => p - q);
    const edge = reach[Math.floor(input.n * 0.97)]!;
    // The body fills most of the floor, and nothing sits more than a little outside it.
    expect(edge).toBeGreaterThan(a.box.halfW * 0.75);
    expect(reach[input.n - 1]!).toBeLessThanOrEqual(edge * 1.16);
    expect(reach[input.n - 1]!).toBeGreaterThan(edge);
  });

  it('is at least as tall as it is wide, taller on a phone, and leaves the dates room there', () => {
    const wide = arrangeStrata(input, 2.2);
    const phone = arrangeStrata(input, 0.6);
    for (const a of [wide, phone, arrangeStrata(input, 1)]) {
      expectInsideBox(a, input.n);
      expect(a.box.halfH).toBeGreaterThanOrEqual(a.box.halfW - 1e-9);
    }
    expect(phone.box.halfH / phone.box.halfW).toBeGreaterThan(1.4);
    expect(phone.box.halfW).toBeLessThan(boxFor(0.6).halfW * 0.9);
    // Seen from its angle, it takes the height the screen has: no taller, and not much shorter.
    for (const [a, aspect] of [[wide, 2.2], [phone, 0.6]] as const) {
      const seen = a.box.halfH * Math.sin(STRATA.phi) + a.box.halfD! * Math.cos(STRATA.phi);
      expect(seen).toBeCloseTo(boxFor(aspect).halfH, 6);
    }
  });

  it('hoops every month at its height and names them on one upright line', () => {
    const a = arrangeStrata(input, 1.6);
    expect(a.marks.length).toBeGreaterThanOrEqual(4); // five months of history
    for (const [i, m] of a.marks.entries()) {
      expect(m.kind).toBe('tick');
      expect(m.at[0]).toBe(a.marks[0]!.at[0]);
      expect(m.at[2]).toBe(a.marks[0]!.at[2]);
      expect(Math.abs(m.at[1])).toBeLessThan(a.box.halfH);
      if (i > 0) expect(m.at[1]).toBeGreaterThan(a.marks[i - 1]!.at[1]);
    }
    // Every hoop lies flat, and there is one at the floor, one on top and one for each month named.
    const levels = new Set<string>();
    let upright = 0;
    for (let k = 0; k < a.lines.length; k += 6) {
      if (a.lines[k + 1] === a.lines[k + 4]) levels.add(a.lines[k + 1]!.toFixed(4));
      else upright++;
    }
    expect(levels.size).toBe(a.marks.length + 2);
    expect(upright).toBe(1);
  });

  it('handles nothing, one chunk, a history with no map, and a map that is a single spot', () => {
    expectInsideBox(arrangeStrata(mapped(history(0, 1, 1)), 1.6), 0);
    const one = arrangeStrata(mapped(history(1, 1, 1)), 1.6);
    expectInsideBox(one, 1);
    expect(one.marks).toHaveLength(0);
    // No map: the layers are still spread over the floor, not stacked on one line.
    const bare = arrangeStrata(history(400, 60, 2), 1.6);
    expectInsideBox(bare, 400);
    expect(new Set(Array.from({ length: 400 }, (_, i) => `${point(bare, i)[0].toFixed(3)},${point(bare, i)[2].toFixed(3)}`)).size).toBeGreaterThan(300);
    const spot = arrangeStrata({ ...history(50, 30, 1), home: new Float32Array(150).fill(2) }, 1.6);
    expectInsideBox(spot, 50);
    for (let i = 0; i < 50; i++) expect(ground(spot, i)).toBe(0);
  });
});

/** The same history with eight near neighbours for every chunk, most of them in its own project. */
function linked(input: ArrangeInput, seed = 23): ArrangeInput {
  const rand = rng(seed);
  const members = input.projectNames.map((_, p) => Array.from({ length: input.n }, (_, i) => i).filter((i) => input.project[i] === p));
  const knn = new Uint32Array(input.n * 8);
  for (let i = 0; i < input.n; i++) {
    const own = members[input.project[i]!]!;
    for (let j = 0; j < 8; j++) knn[i * 8 + j] = rand() < 0.85 ? own[Math.floor(rand() * own.length)]! : Math.floor(rand() * input.n);
  }
  return { ...input, knn, knnWidth: 8 };
}

describe('the ties between projects', () => {
  // Five chunks: two in project a, two in b, one that no project could be proven for.
  const small: ArrangeInput = {
    n: 5,
    ts: Uint32Array.of(1, 2, 3, 4, 5),
    project: Uint32Array.of(0, 0, 1, 1, 2),
    projectNames: ['a', 'b', 'loose'],
    unsorted: 2,
    knnWidth: 3,
    // 3 lists itself and 4 lists a chunk that does not exist: empty places, not links.
    knn: Uint32Array.of(1, 2, 4, 0, 3, 2, 3, 4, 0, 3, 0, 1, 0, 9, 1),
  };

  it('says a link joins two projects only when both ends have one and they differ', () => {
    expect(joinsProjects(0, 1, 2)).toBe(true);
    expect(joinsProjects(1, 1, 2)).toBe(false);
    expect(joinsProjects(0, 2, 2)).toBe(false);
    expect(joinsProjects(2, 0, 2)).toBe(false);
    expect(joinsProjects(0, 2, undefined)).toBe(true); // a store with no unsorted group
  });

  it('counts the links drawn, per project and between each pair', () => {
    const two = projectTies(small, 2);
    expect(two.links).toBe(8);
    expect(two.cross).toBe(3);
    expect(Array.from(two.total)).toEqual([4, 3, 1]);
    expect(Array.from(two.leaving)).toEqual([2, 1, 0]);
    expect(two.between[0 * 3 + 1]).toBe(3);
    expect(two.between[1 * 3 + 0]).toBe(3);
    // Nothing is tied to the chunks without a project, however many links reach them.
    expect(two.between[0 * 3 + 2]! + two.between[2 * 3 + 0]! + two.between[1 * 3 + 2]! + two.between[2 * 3 + 1]!).toBe(0);
    const three = projectTies(small, 3);
    expect(three.links).toBe(13);
    expect(three.cross).toBe(6);
    // Asking for more links than the index keeps counts the ones it keeps.
    expect(projectTies(small, 50).links).toBe(13);
  });

  it('counts the same links the map draws, and nothing without an index', () => {
    const input = linked(history(1200, 60, 4));
    const ties = projectTies(input);
    expect(ties.links).toBeGreaterThan(1200 * LINKS_DRAWN * 0.98); // all but the few that list themselves
    expect(ties.links).toBeLessThanOrEqual(1200 * LINKS_DRAWN);
    expect(ties.cross).toBeGreaterThan(0);
    expect(ties.cross).toBe(ties.leaving.reduce((a, b) => a + b, 0));
    expect(ties.links).toBe(ties.total.reduce((a, b) => a + b, 0));
    expect(ties.cross * 2).toBe(ties.between.reduce((a, b) => a + b, 0));
    const none = projectTies(history(1200, 60, 4));
    expect(none.links).toBe(0);
    expect(none.cross).toBe(0);
  });
});

describe('sharing a ring out as arcs', () => {
  const span = (arcs: { from: Float64Array; to: Float64Array }, p: number) => arcs.to[p]! - arcs.from[p]!;

  it('gives each count its share, clockwise from the top, with a gap after each', () => {
    const arcs = ringArcs([600, 300, 100], { gap: 0.04, least: 0.05 });
    const room = 2 * Math.PI - 3 * 0.04;
    expect(span(arcs, 0)).toBeCloseTo(room * 0.6, 9);
    expect(span(arcs, 1)).toBeCloseTo(room * 0.3, 9);
    expect(span(arcs, 2)).toBeCloseTo(room * 0.1, 9);
    expect(arcs.from[0]).toBeCloseTo(0.02, 9);
    expect(arcs.from[1]! - arcs.to[0]!).toBeCloseTo(0.04, 9);
    expect(arcs.from[2]! - arcs.to[1]!).toBeCloseTo(0.04, 9);
    expect(arcs.to[2]).toBeCloseTo(2 * Math.PI - 0.02, 9);
  });

  it('never makes an arc shorter than the least, and takes the room from the larger ones in proportion', () => {
    const arcs = ringArcs([5000, 2500, 3, 1], { gap: 0.04, least: 0.05 });
    expect(span(arcs, 2)).toBeCloseTo(0.05, 9);
    expect(span(arcs, 3)).toBeCloseTo(0.05, 9);
    expect(span(arcs, 0) / span(arcs, 1)).toBeCloseTo(2, 9);
    expect(span(arcs, 0) + span(arcs, 1) + span(arcs, 2) + span(arcs, 3) + 4 * 0.04).toBeCloseTo(2 * Math.PI, 9);
    // One that only falls short once the first small ones have taken their room is caught too.
    const tight = ringArcs([1000, 9, 8, 1, 1, 1, 1, 1, 1], { gap: 0.02, least: 0.6 });
    for (let p = 0; p < 9; p++) expect(span(tight, p)).toBeGreaterThanOrEqual(0.6 - 1e-9);
    expect(tight.to[8]).toBeLessThanOrEqual(2 * Math.PI + 1e-9);
  });

  it('gives nothing to an empty count, the whole ring to an only one, and fits any number', () => {
    const gappy = ringArcs([10, 0, 10], { gap: 0.04, least: 0.05 });
    expect(span(gappy, 1)).toBe(0);
    expect(span(gappy, 0)).toBeCloseTo(span(gappy, 2), 9);
    expect(span(gappy, 0) * 2 + 0.08).toBeCloseTo(2 * Math.PI, 9);
    expect(span(ringArcs([7], { gap: 0.04, least: 0.05 }), 0)).toBeCloseTo(2 * Math.PI, 9);
    expect(Array.from(ringArcs([], { gap: 0.04, least: 0.05 }).from)).toEqual([]);
    expect(span(ringArcs([0, 0], { gap: 0.04, least: 0.05 }), 0)).toBe(0);
    // Five hundred projects cannot each have the gap and the least asked for: both give way.
    const many = ringArcs(Array.from({ length: 500 }, (_, i) => 500 - i), { gap: 0.04, least: 0.05 });
    for (let p = 0; p < 500; p++) {
      expect(span(many, p)).toBeGreaterThan(0);
      if (p > 0) expect(many.from[p]).toBeGreaterThan(many.to[p - 1]!);
    }
    expect(many.to[499]).toBeLessThanOrEqual(2 * Math.PI);
  });
});

describe('the ties arrangement', () => {
  const input = linked({ ...history(3000, 120, 5), unsorted: 4 });
  const lettering = { letter: 0.03, pad: 0.07 };
  const turn = (x: number, y: number) => (Math.atan2(x, y) + 2 * Math.PI) % (2 * Math.PI);
  const counts = (of: ArrangeInput) => {
    const count = new Uint32Array(of.projectNames.length);
    for (let i = 0; i < of.n; i++) count[of.project[i]!] = count[of.project[i]!]! + 1;
    return count;
  };

  it('is flat, finite, inside its box, the same every time, and asks for its lines', () => {
    const a = arrangeTies(input, 1.6, lettering);
    expectInsideBox(a, input.n);
    expect(a.faceOn).toBe(true);
    expect(a.ties).toBe(true);
    expect(a.pitch).toBeGreaterThan(0);
    expect(Array.from(arrangeTies(input, 1.6, lettering).targets)).toEqual(Array.from(a.targets));
    for (let i = 0; i < input.n; i++) expect(point(a, i)[2]).toBe(0);
    // No other arrangement asks for them.
    for (const other of [arrangeTimeline(input, 1.6), arrangeProjects(mapped(input), 1.6), arrangeSessions(input, 1.6), arrangeClock(input, 1.6), arrangeStrata(mapped(input), 1.6)]) expect(other.ties).toBeUndefined();
  });

  it('keeps every chunk on its own project\'s arc, inside one band, a seat to itself', () => {
    const a = arrangeTies(input, 1.6, lettering);
    const arcs = ringArcs(counts(input), RING);
    let inner = Infinity;
    let outer = 0;
    const seats = new Set<string>();
    for (let i = 0; i < input.n; i++) {
      const [x, y] = point(a, i);
      const at = turn(x, y);
      const p = input.project[i]!;
      expect(at).toBeGreaterThanOrEqual(arcs.from[p]! - 1e-6);
      expect(at).toBeLessThanOrEqual(arcs.to[p]! + 1e-6);
      inner = Math.min(inner, Math.hypot(x, y));
      outer = Math.max(outer, Math.hypot(x, y));
      seats.add(`${x.toFixed(5)},${y.toFixed(5)}`);
    }
    expect(seats.size).toBe(input.n);
    // A band, not a disc: thin beside the ring's radius, so the middle is left for the lines.
    expect(outer - inner).toBeLessThan(outer * RING.band);
    expect(inner).toBeGreaterThan(outer * 0.8);
  });

  it('fills an arc in the order things were said, and no two chunks are nearer than a point', () => {
    const a = arrangeTies(input, 1.6, lettering);
    const last = new Map<number, number>();
    for (let i = 0; i < input.n; i++) {
      const at = turn(point(a, i)[0], point(a, i)[1]);
      const p = input.project[i]!;
      if (last.has(p)) expect(at).toBeGreaterThanOrEqual(last.get(p)! - 1e-6);
      last.set(p, at);
    }
    // Neighbours along an arc and across the band are at least a point apart.
    let nearest = Infinity;
    for (let i = 0; i < 400; i++) for (let j = i + 1; j < 400; j++) nearest = Math.min(nearest, Math.hypot(point(a, i)[0] - point(a, j)[0], point(a, i)[1] - point(a, j)[1]));
    expect(nearest).toBeGreaterThanOrEqual(a.pitch * 0.98);
  });

  it('names every project by its arc with the share of its links that leave it', () => {
    const a = arrangeTies(input, 1.6, lettering);
    const ties = projectTies(input);
    const count = counts(input);
    const arcs = ringArcs(count, RING);
    expect(a.marks).toHaveLength(5);
    for (const m of a.marks) {
      const p = m.project!;
      expect(m.kind).toBe('name');
      expect(m.text).toBe(input.projectNames[p]);
      expect(m.weight).toBe(count[p]);
      // Outside the ring on a wide screen, in the direction of the middle of its arc.
      const [x, y] = [m.at[0], m.at[1]];
      const mid = (arcs.from[p]! + arcs.to[p]!) / 2;
      if (m.anchor !== 'middle') expect(Math.abs(turn(x, y) - mid)).toBeLessThan(0.02);
      expect(Math.hypot(x, y)).toBeGreaterThan(Math.hypot(point(a, 0)[0], point(a, 0)[1]));
      expect(Math.abs(x)).toBeLessThanOrEqual(a.box.halfW);
      expect(Math.abs(y)).toBeLessThanOrEqual(a.box.halfH);
      if (p === 4) {
        // The chunks no project could be proven for are tied to nothing, and say so by saying nothing.
        expect(m.leftover).toBe(true);
        expect(m.note).toBeUndefined();
      } else expect(m.note).toBe(`${Math.round((100 * ties.leaving[p]!) / ties.total[p]!)}% out`);
    }
    expect(ties.leaving[4]).toBe(0);
  });

  it('writes a name inside the ring, alone, where there is no room beside it', () => {
    const phone = arrangeTies(input, 0.6, lettering);
    expectInsideBox(phone, input.n);
    const ringAt = Math.min(...Array.from({ length: input.n }, (_, i) => Math.hypot(point(phone, i)[0], point(phone, i)[1])));
    const within = phone.marks.filter((m) => Math.hypot(m.at[0], m.at[1]) < ringAt);
    expect(within.length).toBeGreaterThan(0);
    for (const m of within) {
      expect(m.note).toBeUndefined();
      expect(m.anchor).toBe('middle');
    }
    for (const m of phone.marks) {
      expect(Math.abs(m.at[0])).toBeLessThanOrEqual(phone.box.halfW);
      expect(Math.abs(m.at[1])).toBeLessThanOrEqual(phone.box.halfH);
    }
    // The ring still takes the width of the screen: it did not shrink to make the room.
    expect(ringAt).toBeGreaterThan(phone.box.halfW * 0.7);
    // On a wide screen nothing has to go inside.
    const wide = arrangeTies(input, 2, lettering);
    const wideRing = Math.min(...Array.from({ length: input.n }, (_, i) => Math.hypot(point(wide, i)[0], point(wide, i)[1])));
    for (const m of wide.marks) expect(Math.hypot(m.at[0], m.at[1])).toBeGreaterThan(wideRing);
  });

  it('handles nothing, one chunk, one project, no index, and more projects than a ring has room to name', () => {
    expectInsideBox(arrangeTies(linked(history(0, 1, 1)), 1.6, lettering), 0);
    const one = arrangeTies(linked(history(1, 1, 1)), 1.6);
    expectInsideBox(one, 1);
    expect(one.marks).toHaveLength(1);
    expect(one.marks[0]!.note).toBeUndefined(); // its only link is to itself, which is no link
    const only = arrangeTies(linked(history(500, 30, 1)), 1.6, lettering);
    expectInsideBox(only, 500);
    expect(only.marks[0]!.note).toBe('0% out');
    // No index to take links from: the ring is still drawn, and nothing is claimed about ties.
    const bare = arrangeTies(history(500, 30, 3), 1.6, lettering);
    expectInsideBox(bare, 500);
    for (const m of bare.marks) expect(m.note).toBeUndefined();
    const sixty = linked(history(4000, 90, 60));
    const crowd = arrangeTies(sixty, 0.6, lettering);
    expectInsideBox(crowd, 4000);
    expect(new Set(Array.from({ length: 4000 }, (_, i) => `${point(crowd, i)[0].toFixed(5)},${point(crowd, i)[1].toFixed(5)}`)).size).toBe(4000);
    // On a phone there is no room beside the ring, and inside it only the longer arcs are named:
    // the largest projects, and the few whose arcs are at the top and bottom, where a name fits outside.
    const count = counts(sixty);
    const arcs = ringArcs(count, RING);
    const named = new Set(crowd.marks.map((m) => m.project));
    expect(named.has(0)).toBe(true);
    expect(named.size).toBeGreaterThan(3);
    expect(named.size).toBeLessThan(30);
    for (let p = 0; p < 60; p++) {
      const side = Math.abs(Math.sin((arcs.from[p]! + arcs.to[p]!) / 2));
      if (count[p]! > 0 && !named.has(p)) {
        expect(arcs.to[p]! - arcs.from[p]!).toBeLessThan(RING.named);
        expect(side).toBeGreaterThan(0.25);
      }
    }
    // On a wide screen the same sixty all have a name to claim a place with.
    expect(arrangeTies(sixty, 2, lettering).marks).toHaveLength(Array.from(count).filter((c) => c > 0).length);
  });
});

/** Invented repeats: `count` things, the first said in the most chunks, each spread over the whole history. */
function repeated(input: ArrangeInput, count: number, seed = 31): EchoGroup[] {
  const rand = rng(seed);
  return Array.from({ length: count }, (_, g) => {
    const size = Math.max(2, Math.round(40 / (g + 1)));
    return { particles: Array.from({ length: size }, () => Math.floor(rand() * input.n)) };
  });
}

describe('sharing the chunks out between the rows', () => {
  it('gives every chunk to one row or to none, and counts both', () => {
    const input = history(900, 120, 4);
    const groups = repeated(input, 8);
    const rows = echoRows(input.n, groups);
    expect(rows.rowOf).toHaveLength(900);
    expect(rows.groups).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const counted = new Array<number>(rows.groups.length).fill(0);
    let rest = 0;
    for (const row of rows.rowOf) {
      if (row < 0) rest++;
      else counted[row]!++;
    }
    expect(counted).toEqual(rows.counts);
    expect(rest).toBe(rows.rest);
    expect(rows.counts.reduce((a, b) => a + b, 0) + rows.rest).toBe(900);
  });

  it('gives a chunk that two things name to the first of them', () => {
    const rows = echoRows(10, [{ particles: [1, 2, 3] }, { particles: [3, 4] }, { particles: [4, 3] }, { particles: [9] }]);
    expect(Array.from(rows.rowOf)).toEqual([-1, 0, 0, 0, 1, -1, -1, -1, -1, 2]);
    // The third thing has nothing left that is its own, so it gets no row, and the fourth keeps its own number.
    expect(rows.groups).toEqual([0, 1, 3]);
    expect(rows.counts).toEqual([3, 1, 1]);
    expect(rows.rest).toBe(5);
  });

  it('has at most twelve rows, and fewer when asked', () => {
    const input = history(4000, 200, 5);
    const groups = repeated(input, 40);
    expect(ECHO_ROWS).toBe(12);
    expect(echoRows(input.n, groups).groups).toHaveLength(12);
    expect(echoRows(input.n, groups, 5).groups).toEqual([0, 1, 2, 3, 4]);
    expect(echoRows(input.n, groups, 0)).toMatchObject({ groups: [], counts: [], rest: 4000 });
  });

  it('ignores chunk numbers that are not chunks of this history', () => {
    const rows = echoRows(5, [{ particles: [-1, 5, 99, 2.5, Number.NaN, 4, 4] }, { particles: [] }, { particles: [7] }]);
    expect(Array.from(rows.rowOf)).toEqual([-1, -1, -1, -1, 0]);
    expect(rows.groups).toEqual([0]);
    expect(rows.counts).toEqual([1]);
    expect(echoRows(0, [{ particles: [0] }])).toMatchObject({ groups: [], rest: 0 });
  });
});

describe('the echoes arrangement', () => {
  const input = history(3000, 180, 5);
  const groups = repeated(input, 20);
  const rows = echoRows(input.n, groups);

  it('is the same every time, finite and inside its box, on any screen', () => {
    for (const aspect of [0.6, 1, 1.6, 2.2]) {
      const a = arrangeEchoes(input, aspect, groups);
      expectInsideBox(a, input.n);
      expect(Array.from(arrangeEchoes(input, aspect, groups).targets)).toEqual(Array.from(a.targets));
      expect(a.faceOn).toBe(true);
      expect(a.pitch).toBeGreaterThan(0);
      for (let i = 0; i < input.n; i++) expect(point(a, i)[2]).toBe(0);
    }
  });

  it('stands each row above the next, and all of them above the strip', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    const low = new Array<number>(rows.groups.length).fill(Infinity);
    const high = new Array<number>(rows.groups.length).fill(-Infinity);
    let stripTop = -Infinity;
    for (let i = 0; i < input.n; i++) {
      const row = rows.rowOf[i]!;
      const y = point(a, i)[1];
      if (row < 0) stripTop = Math.max(stripTop, y);
      else {
        low[row] = Math.min(low[row]!, y);
        high[row] = Math.max(high[row]!, y);
      }
    }
    for (let r = 1; r < rows.groups.length; r++) expect(high[r]!).toBeLessThan(low[r - 1]!);
    expect(stripTop).toBeLessThan(low[rows.groups.length - 1]!);
  });

  it('runs every row and the strip left to right by date, on the same weeks', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    const axis = timeBins(input.ts);
    // Two chunks of the same week are in the same bar whichever row they are in, and a later week is further right.
    const edges = new Array<{ min: number; max: number } | undefined>(axis.bins);
    for (let i = 0; i < input.n; i++) {
      const bin = binOf(input.ts[i]!, axis);
      const x = point(a, i)[0];
      const e = (edges[bin] ??= { min: Infinity, max: -Infinity });
      e.min = Math.min(e.min, x);
      e.max = Math.max(e.max, x);
    }
    let last = -Infinity;
    for (const e of edges) {
      if (!e) continue;
      expect(e.min).toBeGreaterThan(last);
      last = e.max;
    }
  });

  it('puts no two chunks in the same place', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    const seen = new Set<string>();
    for (let i = 0; i < input.n; i++) seen.add(`${point(a, i)[0].toFixed(5)},${point(a, i)[1].toFixed(5)}`);
    expect(seen.size).toBe(input.n);
  });

  it('marks the strip quiet and nothing else, and spaces the rows further apart to match', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    expect(a.quiet).toHaveLength(input.n);
    for (let i = 0; i < input.n; i++) expect(a.quiet![i]).toBe(rows.rowOf[i]! < 0 ? 1 : 0);
    expect(a.loud).toBeGreaterThanOrEqual(1);
    expect(a.loud).toBeLessThanOrEqual(ECHO.loud);
    // Neighbours in a row are `loud` gaps apart, and neighbours in the strip one.
    const axis = timeBins(input.ts);
    const gaps = (quiet: number) => {
      const level = new Map<string, number[]>();
      for (let i = 0; i < input.n; i++) {
        if (a.quiet![i] !== quiet) continue;
        const key = `${binOf(input.ts[i]!, axis)}:${point(a, i)[1].toFixed(5)}`;
        level.set(key, [...(level.get(key) ?? []), point(a, i)[0]]);
      }
      let least = Infinity;
      for (const xs of level.values()) {
        xs.sort((p, q) => p - q);
        for (let k = 1; k < xs.length; k++) least = Math.min(least, xs[k]! - xs[k - 1]!);
      }
      return least;
    };
    expect(gaps(1)).toBeCloseTo(a.pitch, 5);
    expect(gaps(0)).toBeCloseTo(a.pitch * a.loud!, 5);
  });

  it('makes a row closer set, not taller than its room, when one week is full of one thing', () => {
    const busy = history(3000, 180, 5);
    const week = Array.from({ length: busy.n }, (_, i) => i).filter((i) => busy.ts[i]! - busy.ts[0]! < 7 * DAY);
    const burst = [{ particles: week }, ...repeated(busy, 6)];
    expect(week.length).toBeGreaterThan(60);
    const a = arrangeEchoes(busy, 1.6, burst);
    expectInsideBox(a, busy.n);
    // Without that week the rows have the gap they like, whatever the strip's is. With it, a smaller one.
    const calm = arrangeEchoes(busy, 1.6, repeated(busy, 6));
    expect(calm.loud! * calm.pitch).toBeGreaterThan(ECHO.step * 0.9);
    expect(calm.loud! * calm.pitch).toBeLessThanOrEqual(ECHO.step + 1e-9);
    expect(a.loud! * a.pitch).toBeLessThan(calm.loud! * calm.pitch * 0.8);
    const placed = echoRows(busy.n, burst);
    let rowLow = Infinity;
    let nextHigh = -Infinity;
    for (let i = 0; i < busy.n; i++) {
      if (placed.rowOf[i] === 0) rowLow = Math.min(rowLow, point(a, i)[1]);
      if (placed.rowOf[i] === 1) nextHigh = Math.max(nextHigh, point(a, i)[1]);
    }
    expect(nextHigh).toBeLessThan(rowLow);
  });

  it('numbers each row as its thing is numbered in the list, with how many chunks it holds', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    const marks = a.marks.filter((m) => m.kind === 'row');
    expect(marks).toHaveLength(rows.groups.length);
    marks.forEach((m, r) => {
      expect(m.text).toBe(`#${rows.groups[r]! + 1}`);
      expect(m.pick).toBe(rows.groups[r]);
      expect(m.note).toBe(String(rows.counts[r]));
      expect(m.anchor).toBe('start');
      expect(m.at[0]).toBeCloseTo(-a.box.halfW, 6);
    });
    // Top to bottom in the order of the list.
    for (let r = 1; r < marks.length; r++) expect(marks[r]!.at[1]).toBeLessThan(marks[r - 1]!.at[1]);
    // Every chunk is to the right of the numbers.
    let leftmost = Infinity;
    for (let i = 0; i < input.n; i++) leftmost = Math.min(leftmost, point(a, i)[0]);
    expect(leftmost).toBeGreaterThan(-a.box.halfW + 0.05);
  });

  it('shows numbers, counts and dates, and never a word of what was said', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    for (const m of a.marks) {
      if (m.kind === 'row') expect(`${m.text} ${m.note ?? ''}`).toMatch(/^#\d+ [\d,]*$/);
      else if (m.text !== 'everything else') expect(m.text).toMatch(/^((Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Q[1-4])( \d{4})?|\d{4}|\d{4}-\d\d-\d\d)$/);
    }
    const rest = a.marks.find((m) => m.text === 'everything else');
    expect(rest?.note).toBe(rows.rest.toLocaleString('en-US'));
    expect(a.marks.filter((m) => m.kind === 'name')).toHaveLength(0);
  });

  it('drops the counts, not the numbers, where the picture is too narrow for both', () => {
    // A phone: the lettering is large beside the picture.
    const narrow = arrangeEchoes(input, 0.6, groups, { letter: 0.06, pad: 0.2 });
    const marks = narrow.marks.filter((m) => m.kind === 'row');
    expect(marks).toHaveLength(rows.groups.length);
    for (const m of marks) expect(m.note).toBeUndefined();
    expectInsideBox(narrow, input.n);
    // On a wide screen there is room for both.
    const wide = arrangeEchoes(input, 2, groups, { letter: 0.02, pad: 0.06 });
    for (const m of wide.marks.filter((mark) => mark.kind === 'row')) expect(m.note).toMatch(/^\d+$/);
    // The numbers never take more than three tenths of the width, whatever the lettering.
    const huge = arrangeEchoes(input, 0.6, groups, { letter: 0.4, pad: 1 });
    expectInsideBox(huge, input.n);
    let leftmost = Infinity;
    for (let i = 0; i < input.n; i++) leftmost = Math.min(leftmost, point(huge, i)[0]);
    expect(leftmost).toBeLessThan(-huge.box.halfW + 0.3 * 2 * huge.box.halfW + 0.2);
  });

  it('draws a line under every row and under the strip, and one up from each date', () => {
    const a = arrangeEchoes(input, 1.6, groups);
    let level = 0;
    let upright = 0;
    for (let k = 0; k < a.lines.length; k += 6) {
      if (a.lines[k + 1] === a.lines[k + 4]) level++;
      else upright++;
    }
    expect(level).toBe(rows.groups.length + 1);
    expect(upright).toBe(a.marks.filter((m) => m.kind === 'tick' && m.text !== 'everything else').length);
  });

  it('copes with nothing repeated, one chunk and none', () => {
    const none = arrangeEchoes(input, 1.6, []);
    expectInsideBox(none, input.n);
    expect(none.quiet).toBeUndefined();
    expect(none.loud).toBeUndefined();
    expect(none.marks.filter((m) => m.kind === 'row')).toHaveLength(0);
    expect(none.marks.find((m) => m.text === 'everything else')).toBeUndefined();

    const one = arrangeEchoes(history(1, 1, 1), 1.6, [{ particles: [0] }]);
    expectInsideBox(one, 1);
    expect(Array.from(one.quiet!)).toEqual([0]);
    expect(one.marks.filter((m) => m.kind === 'row')).toHaveLength(1);

    const empty = arrangeEchoes(history(0, 1, 1), 1.6, [{ particles: [0] }]);
    expect(empty.targets).toHaveLength(0);
    expect(empty.lines.every(Number.isFinite)).toBe(true);

    // Everything is in a row: the strip is empty and still has its line.
    const all = arrangeEchoes(history(40, 30, 2), 1.6, [{ particles: Array.from({ length: 40 }, (_, i) => i) }]);
    expectInsideBox(all, 40);
    expect(Array.from(all.quiet!).every((q) => q === 0)).toBe(true);
    expect(all.marks.find((m) => m.text === 'everything else')?.note).toBe('0');
  });
});

describe('the line under the tabs', () => {
  it('says how many things have a row in echoes, and how many chunks are in none', () => {
    const input = history(900, 120, 4);
    const groups = repeated(input, 8);
    const rows = echoRows(input.n, groups);
    expect(arrangeNote('echoes', input, groups)).toContain('each of the 8 things you repeat most');
    expect(arrangeNote('echoes', input, groups)).toContain(`the other ${rows.rest.toLocaleString('en-US')} chunks`);
    expect(arrangeNote('echoes', input, repeated(input, 40))).toContain('each of the 12 things');
    expect(arrangeNote('echoes', input, [{ particles: [3] }])).toContain('one row for the thing you repeat most');
    expect(arrangeNote('echoes', input)).toContain('the other 900 chunks');
  });

  it('counts the links that join projects out of the links drawn', () => {
    const input = linked(history(1200, 60, 4));
    const ties = projectTies(input);
    expect(arrangeNote('ties', input)).toContain(`${ties.cross.toLocaleString('en-US')} of ${ties.links.toLocaleString('en-US')}`);
    expect(arrangeNote('ties', history(10, 30, 2))).toContain('0 of 0');
  });

  it('says the strata have depth and which way the date runs', () => {
    expect(arrangeNote('strata', history(10, 30, 2))).toMatch(/laid flat.*oldest at the bottom.*turn/);
  });

  it('says whose clock the dial reads', () => {
    expect(arrangeNote('clock', history(10, 30, 2))).toContain('in UTC');
    expect(arrangeNote('clock', { ...history(10, 30, 2), zone: 'local time' })).toContain('in local time');
  });

  it('says what each arrangement shows, with the real bar width', () => {
    expect(arrangeNote('around', history(10, 30, 2))).toContain('more alike');
    expect(arrangeNote('sessions', talked(history(600, 30, 2), 20))).toMatch(/one disc per conversation.*\d+ conversations, the longest \d+ chunks/);
    expect(arrangeNote('sessions', history(10, 30, 2))).toContain('1 conversation,');
    expect(arrangeNote('projects', history(10, 30, 2))).toContain('island');
    expect(arrangeNote('map', history(10, 30, 2))).toContain('meaning');
    expect(arrangeNote('timeline', history(10, 30, 2))).toContain('each bar is a week');
    expect(arrangeNote('timeline', history(10, 3 * 365, 2))).toMatch(/each bar is \d+ weeks/);
  });
});
