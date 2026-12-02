/**
 * Other ways to lay the same particles out.
 *
 * The map places each chunk by meaning. Each function here places the same chunks by something
 * else the store already knows about them: when they were said and which project they belong to.
 * They are pure (numbers in, positions out, no page and no GPU), so they can be tested without a
 * browser, the server pays nothing for them, and the public demo gets every view for free.
 *
 * Every arrangement is centred on the origin and covers the same area whatever the screen's
 * shape: a box `2 * halfW` wide and `2 * halfH` tall, wider on a wide screen and taller on a
 * phone. That keeps the camera distances the map already uses sensible for all of them.
 */

/** Every arrangement the viewer offers, in the order of its tabs and of the keys 1 to 9. */
export const ARRANGE = ['map', 'timeline'] as const;
export type ArrangeName = (typeof ARRANGE)[number];

/** The ones that can be remembered or asked for in the address: they need nothing selected. */
export const SAVED_ARRANGE = ['map', 'timeline'] as const;
export type SavedArrange = (typeof SAVED_ARRANGE)[number];

export function isArrange(value: unknown): value is ArrangeName {
  return (ARRANGE as readonly unknown[]).includes(value);
}

export function isSavedArrange(value: unknown): value is SavedArrange {
  return (SAVED_ARRANGE as readonly unknown[]).includes(value);
}

/** A word or number drawn over the picture at a place in the scene. */
export interface Mark {
  text: string;
  at: [x: number, y: number, z: number];
  /** A name can be clicked (it stands for a project); a tick is a quiet scale label. */
  kind: 'name' | 'tick';
  /** Which side of the text sits on the point. */
  anchor: 'start' | 'middle' | 'end';
  /** For a name: the project it stands for, or null when it stands for several. */
  project?: number | null;
}

export interface Box {
  halfW: number;
  halfH: number;
}

export interface Arrangement {
  /** Where each particle rests: n * 3 numbers. */
  targets: Float32Array;
  /** Every target lies inside this box, centred on the origin. */
  box: Box;
  /** The gap between neighbouring points, which sets how bright each one may be drawn. */
  pitch: number;
  /** True for a flat shape that should be looked at straight on. */
  faceOn: boolean;
  marks: Mark[];
  /** Guide lines, six numbers each: one end, then the other. */
  lines: Float32Array;
}

export interface ArrangeInput {
  /** Number of particles. They are in time order: particle 0 is the oldest. */
  n: number;
  /** Unix seconds per particle, ascending. Exactly n of them. */
  ts: ArrayLike<number>;
  /** Project index per particle (0 is the largest project). */
  project: ArrayLike<number>;
  /** Project names by index. */
  projectNames: readonly string[];
}

/** The box an arrangement fills on a screen whose free area is `aspect` times as wide as tall. */
export function boxFor(aspect: number): Box {
  const a = Math.min(2.2, Math.max(0.6, Number.isFinite(aspect) && aspect > 0 ? aspect : 1.6));
  return { halfW: 1.5 * Math.sqrt(a), halfH: 1.5 / Math.sqrt(a) };
}

// ---- the shared time axis ---------------------------------------------------------------------

export const WEEK = 7 * 24 * 3600;

export interface TimeBins {
  /** Unix seconds of the first and last particle. */
  t0: number;
  t1: number;
  binSeconds: number;
  bins: number;
}

/**
 * The time axis the footer chart and the timeline share: one bar a week, widened to whole
 * multiples of a week if the history is long enough that weekly bars would get too thin.
 */
export function timeBins(ts: ArrayLike<number>): TimeBins {
  const n = ts.length;
  const t0 = n ? ts[0]! : 0;
  const t1 = n ? ts[n - 1]! : 1;
  const weeks = Math.max(1, Math.ceil((t1 - t0 + 1) / WEEK));
  const per = Math.max(1, Math.ceil(weeks / 60));
  const binSeconds = WEEK * per;
  return { t0, t1, binSeconds, bins: Math.max(1, Math.ceil((t1 - t0 + 1) / binSeconds)) };
}

/** Which bar a moment falls in. */
export function binOf(t: number, axis: TimeBins): number {
  return Math.min(axis.bins - 1, Math.max(0, Math.floor((t - axis.t0) / axis.binSeconds)));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Calendar ticks between two moments: months if they fit, else quarters, else years. Each tick
 * says only what changed since the one before it, so the year appears once per year.
 */
export function calendarTicks(from: number, to: number): { t: number; text: string }[] {
  const starts: Date[] = [];
  const first = new Date(from * 1000);
  const cursor = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1));
  // Bounded: a store with a corrupt date must not spin here.
  for (let guard = 0; guard < 2400 && cursor.getTime() / 1000 <= to; guard++) {
    starts.push(new Date(cursor.getTime()));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  if (starts.length === 0) return [{ t: from, text: first.toISOString().slice(0, 10) }];
  const step = starts.length <= 13 ? 1 : starts.length <= 39 ? 3 : 12;
  const kept = starts.filter((d) => d.getUTCMonth() % step === 0);
  let year = -1;
  return kept.map((d) => {
    const y = d.getUTCFullYear();
    const newYear = y !== year;
    year = y;
    const t = d.getTime() / 1000;
    if (step === 12) return { t, text: String(y) };
    const part = step === 3 ? `Q${d.getUTCMonth() / 3 + 1}` : MONTHS[d.getUTCMonth()]!;
    return { t, text: newYear ? `${part} ${y}` : part };
  });
}

// ---- timeline ---------------------------------------------------------------------------------

/** Projects that get a lane of their own. Any beyond these share the last lane. */
export const LANES = 6;

/** How the projects map onto lanes: `named` have their own, and the rest (if any) share one more. */
export function laneCount(projects: number): { named: number; lanes: number } {
  // One project too many for its own lane would be alone in the shared lane, so it simply gets one.
  const named = projects <= LANES + 1 ? Math.max(1, projects) : LANES;
  return { named, lanes: named + (projects > named ? 1 : 0) };
}

/**
 * When each project had attention: time runs left to right, each project has a lane, and each
 * bar is one bar of the footer chart, built from that period's particles. Within a bar the
 * particles fill upwards from the lane's baseline in the order they were said.
 */
export function arrangeTimeline(input: ArrangeInput, aspect: number): Arrangement {
  const { n, ts, project, projectNames } = input;
  const box = boxFor(aspect);
  const { halfW, halfH } = box;
  const axis = timeBins(ts);
  const { named, lanes } = laneCount(projectNames.length);
  const laneOf = (i: number) => Math.min(project[i] ?? 0, lanes - 1);

  const width = 2 * halfW;
  const height = 2 * halfH;
  const tickBand = 0.06 * height; // room under the last lane for the dates
  const laneH = (height - tickBand) / lanes;
  // Each lane, top to bottom: a gap, its bars, its baseline, then its name tucked under the
  // baseline. The name sits against its own bars, well clear of the lane below.
  const caption = Math.min(0.26 * laneH, 0.12);
  const barMax = (laneH - caption) * 0.88;
  const binW = width / axis.bins;
  const usable = binW * 0.84; // the rest is the gap between bars

  const counts = new Uint32Array(lanes * axis.bins);
  let tallest = 0;
  for (let i = 0; i < n; i++) {
    const cell = laneOf(i) * axis.bins + binOf(ts[i]!, axis);
    const c = counts[cell]! + 1;
    counts[cell] = c;
    if (c > tallest) tallest = c;
  }

  // One spacing for the whole picture, so the area of a bar is its count. A bar is a whole
  // number of dots wide; of every width that lets the fullest bar fit its room, take the one
  // that leaves the dots largest.
  let pitch = 0;
  let cols = 1;
  for (let c = 1; c <= 64; c++) {
    const fits = Math.min(0.05, usable / c, barMax / Math.max(1, Math.ceil(tallest / c)));
    if (fits > pitch) {
      pitch = fits;
      cols = c;
    }
  }

  const baseline = (lane: number) => halfH - (lane + 1) * laneH + caption;
  const targets = new Float32Array(n * 3);
  const filled = new Uint32Array(lanes * axis.bins);
  for (let i = 0; i < n; i++) {
    const lane = laneOf(i);
    const bin = binOf(ts[i]!, axis);
    const k = filled[lane * axis.bins + bin]!;
    filled[lane * axis.bins + bin] = k + 1;
    targets[i * 3] = -halfW + bin * binW + (binW - cols * pitch) / 2 + ((k % cols) + 0.5) * pitch;
    targets[i * 3 + 1] = baseline(lane) + (Math.floor(k / cols) + 0.5) * pitch;
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  for (let lane = 0; lane < lanes; lane++) {
    const shared = lane >= named;
    const others = projectNames.length - named;
    marks.push({
      text: shared ? `${others} other projects` : (projectNames[lane] ?? 'no project'),
      at: [-halfW, baseline(lane) - caption / 2, 0],
      kind: 'name',
      anchor: 'start',
      project: shared ? null : lane,
    });
    lines.push(-halfW, baseline(lane), 0, halfW, baseline(lane), 0);
  }
  const span = axis.bins * axis.binSeconds;
  const floor = baseline(lanes - 1);
  for (const tick of calendarTicks(axis.t0, axis.t0 + span)) {
    const x = -halfW + ((tick.t - axis.t0) / span) * width;
    marks.push({ text: tick.text, at: [x, -halfH + tickBand * 0.4, 0], kind: 'tick', anchor: 'middle' });
    lines.push(x, floor, 0, x, halfH, 0);
  }

  return { targets, box, pitch, faceOn: true, marks, lines: Float32Array.from(lines) };
}

/** One line under the tabs saying what the current arrangement shows. */
export function arrangeNote(name: ArrangeName, input: ArrangeInput): string {
  if (name === 'timeline') {
    const per = timeBins(input.ts).binSeconds / WEEK;
    return `by date, left to right. One lane per project, and each bar is ${per === 1 ? 'a week' : `${per} weeks`}.`;
  }
  return 'by meaning: messages that say similar things sit together.';
}
