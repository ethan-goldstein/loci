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
export const ARRANGE = ['map', 'timeline', 'projects', 'sessions', 'around', 'clock', 'strata', 'ties', 'echoes'] as const;
export type ArrangeName = (typeof ARRANGE)[number];

/**
 * The ones that can be remembered or asked for in the address: they need nothing selected. Echoes
 * needs the list of what is repeated, which the page can ask for by itself, so it is one of them.
 */
export const SAVED_ARRANGE = ['map', 'timeline', 'projects', 'sessions', 'clock', 'strata', 'ties', 'echoes'] as const;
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
  /**
   * A name can be clicked (it stands for a project); a tick is a quiet scale label; a row is the
   * number of one row of the picture, and can be clicked to read what the row stands for.
   */
  kind: 'name' | 'tick' | 'row';
  /** Which side of the text sits on the point. */
  anchor: 'start' | 'middle' | 'end';
  /** For a name: the project it stands for, or null when it stands for several. */
  project?: number | null;
  /** For a row: which of the listed things it stands for, counted from 0. */
  pick?: number;
  /** A quiet figure shown after the text, such as a count. */
  note?: string;
  /** How much the mark stands for. Where two marks would overlap, the heavier one is the one shown. */
  weight?: number;
  /** True for the name of the group that belongs to no project, which is drawn quieter than a project's. */
  leftover?: boolean;
}

/**
 * The order in which marks claim their room on screen. Two that would overlap cannot both be
 * shown, and the one that comes first here keeps its place. Marks keep the order they were given
 * in, except that a weighted mark gives way to every heavier one.
 */
export function claimOrder(marks: readonly Mark[]): number[] {
  return marks.map((_, i) => i).sort((a, b) => (marks[b]!.weight ?? Infinity) - (marks[a]!.weight ?? Infinity) || a - b);
}

export interface Box {
  halfW: number;
  halfH: number;
  /** How far the shape reaches towards and away from the viewer. Left out for a flat shape. */
  halfD?: number;
}

export interface Arrangement {
  /** Where each particle rests: n * 3 numbers. */
  targets: Float32Array;
  /** Every target lies inside this box, centred on the origin. */
  box: Box;
  /**
   * For a shape with depth: the angle to look at it from. `phi` is measured down from straight
   * above, so a quarter turn is level with it. The viewer may still turn it as they like.
   */
  view?: { theta?: number; phi?: number };
  /** True to draw the links between near neighbours that join two different projects. */
  ties?: boolean;
  /**
   * One number per particle: 1 for a particle that is background here, 0 for one the picture is
   * about. The background is drawn fainter. Left out when every particle counts the same.
   */
  quiet?: Uint8Array;
  /** How many times larger than `pitch` the gap is between the particles that are not quiet. */
  loud?: number;
  /**
   * For rows and columns: the gap between neighbouring points, which sets how large and how
   * bright each one is drawn. Zero for a shape that is a cloud, not a grid; it is drawn as the
   * map is.
   */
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
  /** The index that holds what belongs to no project, when there is such a group. It is the last one. */
  unsorted?: number;
  /** Where each particle rests in the map: n * 3 numbers. Needed by arrangements that keep the map's shapes. */
  home?: ArrayLike<number>;
  /** Which conversation each particle belongs to. Without it the whole history counts as one. */
  session?: ArrayLike<number>;
  /**
   * The hour of the day of a moment, for the clock. It is handed in, not worked out here, so the
   * same history lays out the same way on every machine that is given the same rule. Greenwich's
   * hours when left out.
   */
  hourOf?: HourOf;
  /** Whose clock `hourOf` reads, as it is said after "times are in": "UTC", "local time". */
  zone?: string;
  /** The index's nearest neighbours: `knnWidth` particle numbers per particle, nearest first. Needed to count ties. */
  knn?: ArrayLike<number>;
  knnWidth?: number;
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
 *
 * Lanes are not all the same height. A lane is as tall as its own fullest bar needs, so one
 * project's one very busy week does not shrink every dot in the picture to leave empty room
 * above the quiet lanes.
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
  // Each lane, top to bottom: a gap, its bars, its baseline, then its name tucked under the
  // baseline. The name sits against its own bars, well clear of the lane below.
  const caption = Math.min((0.26 * (height - tickBand)) / lanes, 0.12);
  const open = height - tickBand - lanes * caption;
  const headroom = (open * 0.12) / lanes;
  const room = open * 0.88; // all the room there is for bars, shared out between the lanes below
  const least = (0.4 * room) / lanes; // no lane gets less than this, however little happened in it
  const binW = width / axis.bins;
  const usable = binW * 0.84; // the rest is the gap between bars

  const counts = new Uint32Array(lanes * axis.bins);
  const peak = new Uint32Array(lanes);
  for (let i = 0; i < n; i++) {
    const lane = laneOf(i);
    const cell = lane * axis.bins + binOf(ts[i]!, axis);
    const c = counts[cell]! + 1;
    counts[cell] = c;
    if (c > peak[lane]!) peak[lane] = c;
  }

  /**
   * The largest spacing at which every lane's fullest bar fits, for bars `c` dots wide, when a
   * lane is only as tall as its own fullest bar needs. A quiet lane is held at the least height,
   * which takes room from the others, so the lanes that need holding are found one round at a time.
   */
  const lanePitch = (c: number): number => {
    const held = new Uint8Array(lanes);
    let fit = Infinity;
    for (let round = 0; round <= lanes; round++) {
      let rows = 0;
      let holds = 0;
      for (let l = 0; l < lanes; l++) {
        if (held[l]) holds++;
        else rows += Math.ceil(peak[l]! / c);
      }
      if (rows === 0) return Infinity;
      fit = (room - holds * least) / rows;
      let changed = false;
      for (let l = 0; l < lanes; l++) {
        if (!held[l] && Math.ceil(peak[l]! / c) * fit < least) {
          held[l] = 1;
          changed = true;
        }
      }
      if (!changed) break;
    }
    return fit;
  };

  // One spacing for the whole picture, so the area of a bar is its count. A bar is a whole
  // number of dots wide; of every width that lets the fullest bars fit, take the one that leaves
  // the dots largest.
  let pitch = 0;
  let cols = 1;
  for (let c = 1; c <= 64; c++) {
    const fits = Math.min(0.05, usable / c, lanePitch(c));
    if (fits > pitch) {
      pitch = fits;
      cols = c;
    }
  }

  // A lane is as tall as its fullest bar, so the room goes to where the history is. Whatever is
  // left over when the dots are as large as they may be is shared out in the same proportions.
  const bars = Array.from(peak, (p) => Math.max(least, Math.ceil(p / cols) * pitch));
  const spare = room / bars.reduce((a, b) => a + b, 0);
  const base = new Float64Array(lanes);
  let top = halfH;
  for (let l = 0; l < lanes; l++) {
    base[l] = top - headroom - bars[l]! * spare;
    top = base[l]! - caption;
  }
  const baseline = (lane: number) => base[lane]!;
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
    // What belongs to no project sits in the shared lane too, but is not counted as a project.
    const leftover = input.unsorted !== undefined && input.unsorted >= named;
    const others = projectNames.length - named - (leftover ? 1 : 0);
    const sharedName = `${others} other project${others === 1 ? '' : 's'}${leftover ? ', and unsorted' : ''}`;
    marks.push({
      text: shared ? sharedName : (projectNames[lane] ?? 'no project'),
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

// ---- packing discs onto shelves ---------------------------------------------------------------

export interface Shelf {
  /** Index of the first disc on this shelf, and how many it holds. */
  first: number;
  count: number;
  /** The height of the line the discs stand on. */
  y: number;
  /** How tall the shelf is: the room its largest disc takes. */
  height: number;
}

export interface Packed {
  /** Centre of each disc. */
  x: Float32Array;
  y: Float32Array;
  /** What each given radius was multiplied by to fit. */
  scale: number;
  shelves: Shelf[];
}

export interface PackOptions {
  /** Space around each disc, as a fraction of its radius. */
  gap: number;
  /** Room kept under every shelf, in the box's own units, for names or dates. */
  band: number;
  /** Whether a shelf that is not full starts at the left or sits in the middle. */
  align: 'start' | 'center';
  /**
   * The least width of each disc's place on its shelf, in the units of the radii: for a disc with
   * something wider than itself standing under it, such as its name. Left out, a place is as wide
   * as its disc.
   */
  widths?: ArrayLike<number>;
}

/**
 * Stands discs on shelves, in the order given, like words on lines: left to right, then down.
 * Every disc keeps its order and touches its shelf, so a row reads along its baseline. The shelf
 * width is chosen to let the discs be as large as the box allows; between two widths that are
 * nearly as good, the one with the more even shelves wins.
 */
export function shelfPack(radii: ArrayLike<number>, box: Box, opts: PackOptions): Packed {
  const n = radii.length;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  if (n === 0) return { x, y, scale: 1, shelves: [] };
  const tall = (i: number) => 2 * Math.max(radii[i]!, 1e-9) * (1 + opts.gap);
  const least = (i: number) => {
    const w = opts.widths?.[i] ?? 0;
    return Number.isFinite(w) && w > 0 ? w : 0;
  };
  const wide = (i: number) => Math.max(tall(i), least(i));
  let widest = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    widest = Math.max(widest, wide(i));
    sum += wide(i);
  }

  /** Breaks the discs into shelves no wider than `limit`. */
  const layout = (limit: number) => {
    const rows: { first: number; count: number; w: number; h: number }[] = [];
    let row = { first: 0, count: 0, w: 0, h: 0 };
    for (let i = 0; i < n; i++) {
      if (row.count > 0 && row.w + wide(i) > limit + 1e-9) {
        rows.push(row);
        row = { first: i, count: 0, w: 0, h: 0 };
      }
      row.w += wide(i);
      row.h = Math.max(row.h, tall(i));
      row.count++;
    }
    rows.push(row);
    const w = Math.max(...rows.map((r) => r.w));
    const h = rows.reduce((a, r) => a + r.h, 0);
    const room = 2 * box.halfH - rows.length * opts.band;
    const scale = room > 0 ? Math.min((2 * box.halfW) / w, room / h) : 0;
    // Size comes first. A short last shelf costs a little, so three and three beats four and two.
    const even = Math.min(...rows.map((r) => r.w)) / w;
    return { rows, w, scale, score: scale * (0.94 + 0.06 * even) };
  };

  let best = layout(sum);
  for (let step = 0; step < 48; step++) {
    // More tries at the narrow end, where one more disc per shelf changes the most.
    const tried = layout(widest + (sum - widest) * (step / 48) ** 2);
    if (tried.score > best.score + 1e-12) best = tried;
  }
  // A box too short for even its name bands still gets a picture: the bands give way.
  const scale = best.scale > 0 ? best.scale : Math.min((2 * box.halfW) / best.w, (2 * box.halfH) / best.rows.reduce((a, r) => a + r.h, 0));
  const band = best.scale > 0 ? opts.band : 0;

  const total = best.rows.reduce((a, r) => a + r.h * scale + band, 0);
  let top = total / 2;
  const shelves: Shelf[] = [];
  for (const row of best.rows) {
    const shelf = top - row.h * scale;
    let left = opts.align === 'center' ? (-row.w * scale) / 2 : -box.halfW + (2 * box.halfW - best.w * scale) / 2;
    for (let i = row.first; i < row.first + row.count; i++) {
      x[i] = left + (wide(i) * scale) / 2;
      y[i] = shelf + Math.max(radii[i]!, 1e-9) * scale;
      left += wide(i) * scale;
    }
    shelves.push({ first: row.first, count: row.count, y: shelf, height: row.h * scale });
    top = shelf - band;
  }
  return { x, y, scale, shelves };
}

/** A circle as guide-line segments, six numbers each. */
function ring(cx: number, cy: number, r: number, out: number[], segments = 56): void {
  for (let s = 0; s < segments; s++) {
    const a = (s / segments) * Math.PI * 2;
    const b = ((s + 1) / segments) * Math.PI * 2;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a), 0, cx + r * Math.cos(b), cy + r * Math.sin(b), 0);
  }
}

// ---- projects ---------------------------------------------------------------------------------

export interface Island {
  project: number;
  count: number;
  x: number;
  y: number;
  /** Every particle of the project lies within this distance of the centre, seen from the front. */
  radius: number;
  /** What the project's shape in the map was multiplied by. */
  zoom: number;
}

/**
 * How much of an island's depth is kept. Islands share one plane and are looked at from the
 * front, where depth would push the ones at the sides out of their rings, so they are flattened
 * to a lens: enough to read as a cloud when the view is turned, and no more.
 */
const ISLAND_DEPTH = 0.3;

/**
 * How much room a name takes in the picture, in the box's units: the width of one letter, and
 * the fixed room around a name. It depends on the screen, so whoever draws the names measures it.
 */
export interface Lettering {
  letter: number;
  pad: number;
}

/** What is written under an island: its project's name, then its number of chunks. */
const islandName = (names: readonly string[], project: number) => names[project] ?? 'no project';
const islandCount = (count: number) => count.toLocaleString('en-US');

/** The most that making room for names may cost the islands, as a share of their size. */
const NAME_COST = 0.5;

/**
 * Where each project's island sits and how big it is. Area follows the number of chunks.
 *
 * With `lettering`, an island's place on its shelf is at least as wide as its name, so a small
 * project next to other small projects still has its name under it.
 */
export function projectIslands(
  input: ArrangeInput,
  aspect: number,
  lettering?: Lettering,
): { islands: Island[]; centres: Float64Array; shelves: Shelf[]; band: number } {
  const { n, project, projectNames, home } = input;
  const box = boxFor(aspect);
  const projects = projectNames.length;
  const count = new Uint32Array(projects);
  const centres = new Float64Array(projects * 3);
  for (let i = 0; i < n; i++) {
    const p = project[i]!;
    if (p >= projects) continue;
    count[p] = count[p]! + 1;
    for (let k = 0; k < 3; k++) centres[p * 3 + k] = centres[p * 3 + k]! + (home?.[i * 3 + k] ?? 0);
  }
  const spread = new Float64Array(projects);
  for (let p = 0; p < projects; p++) for (let k = 0; k < 3; k++) if (count[p]! > 0) centres[p * 3 + k] = centres[p * 3 + k]! / count[p]!;
  for (let i = 0; i < n; i++) {
    const p = project[i]!;
    if (p >= projects) continue;
    spread[p] = spread[p]! + ((home?.[i * 3] ?? 0) - centres[p * 3]!) ** 2 + ((home?.[i * 3 + 1] ?? 0) - centres[p * 3 + 1]!) ** 2;
  }
  const shown: number[] = [];
  for (let p = 0; p < projects; p++) if (count[p]! > 0) shown.push(p);
  const band = 0.14;
  const radii = shown.map((p) => Math.sqrt(count[p]!));
  const opts = { gap: 0.1, band, align: 'center' } as const;
  const open = shelfPack(radii, box, opts);
  let packed = open;
  if (lettering && lettering.letter > 0 && open.scale > 0) {
    // A name is as wide as it is whatever the size of its island, so how many islands' worth of
    // room it needs depends on how large the islands end up, which depends on the room the names
    // take. Start from the islands at their largest and give way until the two agree. No name
    // may claim more than a whole shelf, and the names together may not cost the islands most of
    // their size: past that the smallest names go unshown, as any two that collide do.
    const names = shown.map((p) => Math.min(1.96 * box.halfW, (islandName(projectNames, p).length + islandCount(count[p]!).length) * lettering.letter + Math.max(0, lettering.pad)));
    let scale = open.scale;
    for (let round = 0; round < 16; round++) {
      const next = shelfPack(radii, box, { ...opts, widths: names.map((w) => w / scale) });
      if (!(next.scale >= open.scale * NAME_COST)) break;
      packed = next;
      // Agreed to within a hundredth: the room around a name covers the rest.
      if (next.scale >= scale * 0.99) break;
      scale = next.scale;
    }
  }
  const islands = shown.map((p, k): Island => {
    const radius = Math.sqrt(count[p]!) * packed.scale;
    const rms = Math.sqrt(spread[p]! / count[p]!);
    // Half the radius is the typical distance from the centre, which leaves room for the long tail.
    return { project: p, count: count[p]!, x: packed.x[k]!, y: packed.y[k]!, radius, zoom: rms > 1e-9 ? (0.5 * radius) / rms : 0 };
  });
  return { islands, centres, shelves: packed.shelves, band };
}

/**
 * How big each project is and what is in it: every project becomes an island of its own, largest
 * first, and inside it the particles keep the shape they have in the map. An island's area
 * follows its number of chunks.
 */
export function arrangeProjects(input: ArrangeInput, aspect: number, lettering?: Lettering): Arrangement {
  const { n, project, projectNames, home } = input;
  const box = boxFor(aspect);
  const { islands, centres, shelves, band } = projectIslands(input, aspect, lettering);
  const byProject = new Map(islands.map((island) => [island.project, island]));
  const targets = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const island = byProject.get(project[i]!);
    if (!island) continue;
    const p = island.project;
    let dx = ((home?.[i * 3] ?? 0) - centres[p * 3]!) * island.zoom;
    let dy = ((home?.[i * 3 + 1] ?? 0) - centres[p * 3 + 1]!) * island.zoom;
    const dz = ((home?.[i * 3 + 2] ?? 0) - centres[p * 3 + 2]!) * island.zoom * ISLAND_DEPTH;
    // A straggler far from its project in the map is brought to the island's shore, not left in a neighbour's.
    const d = Math.hypot(dx, dy);
    const shore = island.radius * 0.97;
    if (d > shore) {
      dx *= shore / d;
      dy *= shore / d;
    }
    targets[i * 3] = island.x + dx;
    targets[i * 3 + 1] = island.y + dy;
    targets[i * 3 + 2] = Math.max(-island.radius * 0.5, Math.min(island.radius * 0.5, dz));
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  for (const shelf of shelves) {
    for (let k = shelf.first; k < shelf.first + shelf.count; k++) {
      const island = islands[k]!;
      marks.push({
        text: islandName(projectNames, island.project),
        note: islandCount(island.count),
        at: [island.x, shelf.y - band * 0.5, 0],
        kind: 'name',
        anchor: 'middle',
        project: island.project,
        // The unsorted group comes last but is rarely the smallest: its name must not lose its
        // place to the small projects beside it.
        weight: island.count,
        ...(island.project === input.unsorted ? { leftover: true } : {}),
      });
      ring(island.x, island.y, island.radius, lines);
    }
  }
  return { targets, box, pitch: 0, faceOn: true, marks, lines: Float32Array.from(lines) };
}

// ---- sessions ---------------------------------------------------------------------------------

/** The angle between one seed and the next in a sunflower head: no two seeds line up. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export interface SessionDiscs {
  /** Conversations in the order they began. `first` is the particle that opens each one. */
  first: Uint32Array;
  count: Uint32Array;
  /** For each particle: its conversation's place in that order, and its own place in the conversation. */
  discOf: Uint32Array;
  seat: Uint32Array;
}

/** Groups the particles into conversations, in the order the conversations began. */
export function sessionDiscs(input: ArrangeInput): SessionDiscs {
  const { n, session } = input;
  const place = new Map<number, number>();
  const first: number[] = [];
  const count: number[] = [];
  const discOf = new Uint32Array(n);
  const seat = new Uint32Array(n);
  // Particles are in time order, so the first one seen from a conversation is where it began.
  for (let i = 0; i < n; i++) {
    const id = session?.[i] ?? 0;
    let d = place.get(id);
    if (d === undefined) {
      d = first.length;
      place.set(id, d);
      first.push(i);
      count.push(0);
    }
    discOf[i] = d;
    seat[i] = count[d]!;
    count[d] = count[d]! + 1;
  }
  return { first: Uint32Array.from(first), count: Uint32Array.from(count), discOf, seat };
}

/** A day as a row is dated: the month and the day, with the year where a new year starts. */
function dayLabel(t: number, withYear: boolean): string {
  const d = new Date(t * 1000);
  const day = `${MONTHS[d.getUTCMonth()]!} ${d.getUTCDate()}`;
  return withYear ? `${day}, ${d.getUTCFullYear()}` : day;
}

/**
 * Where the long conversations are: every conversation is a disc of its own chunks, and the discs
 * stand in rows in the order the conversations began, like words on a page. A disc is filled from
 * its centre outward in the order things were said, and each chunk takes the same room, so a
 * disc's area is the conversation's length. Each row is dated at its left end.
 */
export function arrangeSessions(input: ArrangeInput, aspect: number): Arrangement {
  const { n, ts } = input;
  const box = boxFor(aspect);
  const discs = sessionDiscs(input);
  const many = discs.count.length;
  // Room at the left for the dates. A narrow screen gives each unit fewer pixels, so it needs more.
  const gutter = aspect < 1 ? 0.5 : 0.4;
  const gap = 0.16;
  const radii = Float64Array.from(discs.count, (c) => Math.sqrt(c));
  const packed = shelfPack(radii, { halfW: box.halfW - gutter / 2, halfH: box.halfH }, { gap, band: 0, align: 'start' });
  const shift = gutter / 2;
  const step = packed.scale;

  const targets = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const d = discOf(discs, i);
    const k = discs.seat[i]!;
    const r = step * Math.sqrt(k + 0.5);
    targets[i * 3] = packed.x[d]! + shift + r * Math.cos(k * GOLDEN_ANGLE);
    targets[i * 3 + 1] = packed.y[d]! + r * Math.sin(k * GOLDEN_ANGLE);
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  let year = NaN;
  for (const shelf of packed.shelves) {
    const lead = shelf.first;
    const last = shelf.first + shelf.count - 1;
    const left = packed.x[lead]! + shift - radii[lead]! * step * (1 + gap);
    const right = packed.x[last]! + shift + radii[last]! * step * (1 + gap);
    const began = ts[discs.first[lead]!] ?? 0;
    const y = new Date(began * 1000).getUTCFullYear();
    // Beside the middle of its row's first disc, so it cannot be read as the row below's.
    marks.push({ text: dayLabel(began, y !== year), at: [left - 0.04, packed.y[lead]!, 0], kind: 'tick', anchor: 'end' });
    year = y;
    lines.push(left, shelf.y, 0, right, shelf.y, 0);
  }
  // Each seed of a sunflower head has the same room, a circle of radius `step`; neighbours are about this far apart.
  return { targets, box, pitch: many > 0 ? step * Math.sqrt(Math.PI) : 0.05, faceOn: true, marks, lines: Float32Array.from(lines) };
}

const discOf = (discs: SessionDiscs, particle: number): number => discs.discOf[particle]!;

// ---- around one chunk -------------------------------------------------------------------------

export interface AroundInput {
  /** The chunk everything is measured against. */
  focus: number;
  /** How alike it is to each chunk, in particle order: 1 is identical. */
  sims: ArrayLike<number>;
}

const similarity = (v: number | undefined): number => (v !== undefined && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : -1);

/** A few round similarity values strictly between two ends, highest first: where the rings go. */
export function ringLevels(near: number, far: number): number[] {
  const span = near - far;
  if (!(span > 0.02)) return [];
  const step = [0.02, 0.05, 0.1, 0.2, 0.25].find((s) => span / s <= 5) ?? 0.5;
  const out: number[] = [];
  for (let k = Math.ceil(near / step - 1e-9) - 1; k * step > far + step * 0.3 && out.length < 6; k--) out.push(Number((k * step).toFixed(2)));
  return out;
}

/** How far out the nearest chunk sits, and the rim, in the same units as the box. */
export const AROUND = { inner: 0.2, rim: 1.5 } as const;

/** The scale of the around arrangement: the similarity at the inner edge and at the rim. */
export function aroundScale(n: number, around: AroundInput): { near: number; far: number; radius: (sim: number) => number } {
  const others: number[] = [];
  for (let i = 0; i < n; i++) if (i !== around.focus) others.push(similarity(around.sims[i]));
  others.sort((a, b) => b - a);
  const near = others.length > 0 ? others[0]! : 1;
  // The least alike fiftieth would stretch the scale for everything else, so it shares the rim.
  const far = others.length > 0 ? others[Math.min(others.length - 1, Math.floor(others.length * 0.98))]! : 0;
  const span = Math.max(1e-6, near - far);
  return { near, far, radius: (sim) => AROUND.inner + (AROUND.rim - AROUND.inner) * Math.min(1, Math.max(0, (near - sim) / span)) };
}

/** How many directions are tried for the ring labels. */
const SPOKES = 24;

/**
 * The direction with the fewest chunks along it, so the ring labels cover as little as they can.
 * Between equally quiet directions the one nearest straight up wins.
 */
export function quietBearing(targets: ArrayLike<number>, n: number, skip: number): number {
  const count = new Uint32Array(SPOKES);
  for (let i = 0; i < n; i++) {
    if (i === skip) continue;
    const a = Math.atan2(targets[i * 3 + 1]!, targets[i * 3]!);
    const s = Math.min(SPOKES - 1, Math.floor(((a + Math.PI) / (2 * Math.PI)) * SPOKES));
    count[s] = count[s]! + 1;
  }
  let best = 0;
  let bestScore = Infinity;
  for (let s = 0; s < SPOKES; s++) {
    const mid = -Math.PI + ((s + 0.5) / SPOKES) * 2 * Math.PI;
    const fromUp = Math.abs(Math.atan2(Math.sin(mid - Math.PI / 2), Math.cos(mid - Math.PI / 2)));
    const score = count[s]! + fromUp * 1e-3;
    if (score < bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return -Math.PI + ((best + 0.5) / SPOKES) * 2 * Math.PI;
}

/**
 * What else is like this: the selected chunk sits in the middle and every other chunk is placed
 * by how alike it is, nearest first. Distance from the centre is unlikeness, on one straight
 * scale from the nearest chunk to the rim. The direction is the one it lies in on the map, so
 * neighbours in meaning stay on the same side. Rings mark round similarity values.
 */
export function arrangeAround(input: ArrangeInput, _aspect: number, around: AroundInput): Arrangement {
  const { n, home } = input;
  const { focus } = around;
  const scale = aroundScale(n, around);
  const targets = new Float32Array(n * 3);
  const fx = home?.[focus * 3] ?? 0;
  const fy = home?.[focus * 3 + 1] ?? 0;
  for (let i = 0; i < n; i++) {
    if (i === focus) continue; // the centre
    const r = scale.radius(similarity(around.sims[i]));
    const dx = (home?.[i * 3] ?? 0) - fx;
    const dy = (home?.[i * 3 + 1] ?? 0) - fy;
    // Nothing to take a direction from (no map, or the very same spot): fan them out, do not stack them.
    const angle = Math.hypot(dx, dy) > 1e-9 ? Math.atan2(dy, dx) : i * GOLDEN_ANGLE;
    targets[i * 3] = r * Math.cos(angle);
    targets[i * 3 + 1] = r * Math.sin(angle);
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  if (n > 1) {
    // The values are written along one spoke, the quietest one, where they sit on the fewest chunks.
    const spoke = quietBearing(targets, n, focus);
    const along = (r: number): [number, number, number] => [r * Math.cos(spoke), r * Math.sin(spoke), 0];
    for (const level of ringLevels(scale.near, scale.far)) {
      const r = scale.radius(level);
      ring(0, 0, r, lines, 96);
      marks.push({ text: level.toFixed(2), at: along(r), kind: 'tick', anchor: 'middle' });
    }
    ring(0, 0, AROUND.rim, lines, 96);
    marks.push({ text: `${scale.far.toFixed(2)} or less`, at: along(AROUND.rim), kind: 'tick', anchor: 'middle' });
  }
  // A round shape whatever the screen: unlikeness has to mean the same distance in every direction.
  const half = AROUND.rim * 1.07;
  const pitch = Math.min(0.05, Math.max(0.008, Math.sqrt((Math.PI * AROUND.rim ** 2) / Math.max(1, n))));
  return { targets, box: { halfW: half, halfH: half }, pitch, faceOn: true, marks, lines: Float32Array.from(lines) };
}

// ---- clock ------------------------------------------------------------------------------------

/** The hour of the day a moment falls in, with its fraction: 0 up to, but not including, 24. */
export type HourOf = (unixSeconds: number) => number;

/** Hours by the clock in Greenwich. The public demo uses it, so every visitor sees the same dial. */
export const utcHour: HourOf = (t) => (((t % 86400) + 86400) % 86400) / 3600;

/** Hours by the clock on this computer, daylight saving included. */
export const localHour: HourOf = (t) => {
  const d = new Date(t * 1000);
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
};

/** The dial: the oldest chunk sits on the edge of the hole in the middle, the newest on the rim. */
export const CLOCK = { hole: 0.42, rim: 1.5 } as const;

/** How far from the centre a moment sits on the dial. */
export function clockRadius(t: number, t0: number, t1: number): number {
  const span = Math.max(1, t1 - t0);
  return CLOCK.hole + (CLOCK.rim - CLOCK.hole) * Math.min(1, Math.max(0, (t - t0) / span));
}

/**
 * The dial as places a chunk can sit: rings one point apart from the hole to the rim, each cut
 * into as many seats as fit round it, so every seat is about a point wide and a point deep.
 */
export interface Dial {
  /** The gap between neighbouring seats, which is also how large a point is drawn. */
  pitch: number;
  rings: number;
  /** How far ring `j` is from the centre. */
  radius: (ring: number) => number;
  /** How many seats ring `j` has. */
  seats: (ring: number) => number;
}

/** The seats of a dial for `n` chunks: about five seats to a chunk, so busy hours have room to thicken. */
export function clockDial(n: number): Dial {
  const area = Math.PI * (CLOCK.rim ** 2 - CLOCK.hole ** 2);
  const pitch = Math.min(0.022, Math.max(0.0065, 0.44 * Math.sqrt(area / Math.max(1, n))));
  const rings = Math.max(1, Math.floor((CLOCK.rim - CLOCK.hole) / pitch));
  const gap = (CLOCK.rim - CLOCK.hole) / rings;
  const radius = (ring: number) => CLOCK.hole + (ring + 0.5) * gap;
  return { pitch, rings, radius, seats: (ring) => Math.max(1, Math.floor((2 * Math.PI * radius(ring)) / pitch)) };
}

/** How many seats away, at most, a chunk looks for a free one before it shares its own. */
export const CLOCK_REACH = 24;

/**
 * Every step of up to `CLOCK_REACH` seats, as pairs (rings outward, seats round), nearest first.
 * Of two equally near, the one that keeps the time of day comes first, then the later date.
 */
const CLOCK_STEPS = (() => {
  const steps: [number, number][] = [];
  for (let d = -CLOCK_REACH; d <= CLOCK_REACH; d++) for (let a = -CLOCK_REACH; a <= CLOCK_REACH; a++) steps.push([d, a]);
  steps.sort((p, q) => p[0] ** 2 + p[1] ** 2 - (q[0] ** 2 + q[1] ** 2) || Math.abs(p[1]) - Math.abs(q[1]) || q[0] - p[0] || q[1] - p[1]);
  return Int8Array.from(steps.flat());
})();

/**
 * When in the day the work happens: a 24-hour dial with midnight at the top and noon at the
 * bottom, read clockwise. A chunk's angle is the time of day it was said and its distance from
 * the centre is its date, oldest inside. One sitting is a short arc; a habit of late nights is a
 * band on one side of the dial, and a change of habit is that band turning.
 *
 * No two chunks share a seat. A chunk takes the seat for its date and time if that is free; if
 * not, it takes the nearest free one, a little further out or in, or a moment earlier or later.
 * So a busy sitting becomes a thick arc, and its thickness is how much was said in it. A chunk
 * shares a seat only if every seat within `CLOCK_REACH` of its own is taken, which takes a
 * history far too large for the dial.
 */
export function arrangeClock(input: ArrangeInput, _aspect: number): Arrangement {
  const { n, ts } = input;
  const hourOf = input.hourOf ?? utcHour;
  const t0 = n ? ts[0]! : 0;
  const t1 = n ? ts[n - 1]! : 1;
  const span = Math.max(1, t1 - t0);
  const dial = clockDial(n);
  const { rings, pitch } = dial;
  const seats = new Uint32Array(rings);
  const first = new Uint32Array(rings + 1); // where each ring's seats begin in `taken`
  for (let j = 0; j < rings; j++) {
    seats[j] = dial.seats(j);
    first[j + 1] = first[j]! + seats[j]!;
  }
  const taken = new Uint8Array(first[rings]!);
  const targets = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = ts[i]!;
    const turn = (((hourOf(t) / 24) % 1) + 1) % 1;
    const own = Math.min(rings - 1, Math.max(0, Math.floor(((t - t0) / span) * rings)));
    // One step round the dial is one seat of the chunk's own ring, whichever ring it ends up in.
    const stride = 1 / seats[own]!;
    let ringAt = own;
    let seatAt = Math.min(seats[own]! - 1, Math.floor(turn * seats[own]!));
    for (let k = 0; k < CLOCK_STEPS.length; k += 2) {
      const j = own + CLOCK_STEPS[k]!;
      if (j < 0 || j >= rings) continue;
      const round = (((turn + CLOCK_STEPS[k + 1]! * stride) % 1) + 1) % 1; // past midnight comes round again
      const s = Math.min(seats[j]! - 1, Math.floor(round * seats[j]!));
      if (taken[first[j]! + s]) continue;
      ringAt = j;
      seatAt = s;
      break;
    }
    taken[first[ringAt]! + seatAt] = 1;
    const r = dial.radius(ringAt);
    const angle = ((seatAt + 0.5) / seats[ringAt]!) * 2 * Math.PI;
    targets[i * 3] = r * Math.sin(angle);
    targets[i * 3 + 1] = r * Math.cos(angle);
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  ring(0, 0, CLOCK.hole, lines, 72);
  ring(0, 0, CLOCK.rim, lines, 120);
  // The four quarters of the day, named outside the rim, and a short stroke for every hour.
  const out = CLOCK.rim + 0.1;
  const quarters = [
    ['0h', 0, out, 'middle'],
    ['6h', out, 0, 'start'],
    ['12h', 0, -out, 'middle'],
    ['18h', -out, 0, 'end'],
  ] as const;
  for (const [text, x, y, anchor] of quarters) marks.push({ text, at: [x, y, 0], kind: 'tick', anchor });
  for (let h = 0; h < 24; h++) {
    const a = (h / 24) * 2 * Math.PI;
    const from = h % 6 === 0 ? CLOCK.hole : CLOCK.rim;
    const to = CLOCK.rim + (h % 6 === 0 ? 0.045 : 0.03);
    lines.push(from * Math.sin(a), from * Math.cos(a), 0, to * Math.sin(a), to * Math.cos(a), 0);
  }
  if (n > 1) {
    // Dates are written along the quietest direction, where they sit on the fewest chunks.
    const spoke = quietBearing(targets, n, -1);
    for (const tick of calendarTicks(t0, t1)) {
      const r = clockRadius(tick.t, t0, t1);
      if (r <= CLOCK.hole + 1e-6 || r >= CLOCK.rim - 1e-6) continue;
      ring(0, 0, r, lines, 96);
      marks.push({ text: tick.text, at: [r * Math.cos(spoke), r * Math.sin(spoke), 0], kind: 'tick', anchor: 'middle' });
    }
  }
  // A round shape whatever the screen: an hour has to be the same angle everywhere.
  const half = CLOCK.rim * 1.17;
  return { targets, box: { halfW: half, halfH: half }, pitch, faceOn: true, marks, lines: Float32Array.from(lines) };
}

// ---- strata -----------------------------------------------------------------------------------

type Vec3 = [number, number, number];

/** A flat sheet through a cloud of points: its middle and the two directions it runs in. */
export interface Plane {
  centre: Vec3;
  u: Vec3;
  v: Vec3;
}

/**
 * The flat sheet that keeps the most of a cloud's shape: through its middle, along the two
 * directions it is widest in. (The cloud's spread is a 3 by 3 table; turning it until only its
 * diagonal is left gives those directions. Three numbers, so a handful of turns is exact.)
 * Each direction points the way its largest part is positive, so the same cloud always gives the
 * same sheet and never its mirror image.
 */
export function widestPlane(points: ArrayLike<number>, n: number): Plane {
  const centre: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) centre[k] = centre[k]! + points[i * 3 + k]! / n;
  const a = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) a[p]![q] = a[p]![q]! + (points[i * 3 + p]! - centre[p]!) * (points[i * 3 + q]! - centre[q]!);
  }
  const turn = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const size = Math.abs(a[0]![0]!) + Math.abs(a[1]![1]!) + Math.abs(a[2]![2]!);
  for (let sweep = 0; sweep < 32; sweep++) {
    if (Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!) <= size * 1e-14) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      if (a[p]![q] === 0) continue;
      const lean = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
      const t = (lean < 0 ? -1 : 1) / (Math.abs(lean) + Math.sqrt(lean * lean + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (const m of [a, turn]) {
        for (let k = 0; k < 3; k++) {
          const kp = m[k]![p]!;
          const kq = m[k]![q]!;
          m[k]![p] = c * kp - s * kq;
          m[k]![q] = s * kp + c * kq;
        }
      }
      for (let k = 0; k < 3; k++) {
        const pk = a[p]![k]!;
        const qk = a[q]![k]!;
        a[p]![k] = c * pk - s * qk;
        a[q]![k] = s * pk + c * qk;
      }
    }
  }
  // Widest first. Equally wide ones keep the order x, y, z, so a round cloud is not turned at all.
  const order = [0, 1, 2].sort((p, q) => a[q]![q]! - a[p]![p]! || p - q);
  const axis = (j: number): Vec3 => {
    const d: Vec3 = [turn[0]![j]!, turn[1]![j]!, turn[2]![j]!];
    const big = d.reduce((best, x, k) => (Math.abs(x) > Math.abs(d[best]!) + 1e-12 ? k : best), 0);
    return d[big]! < 0 ? [-d[0], -d[1], -d[2]] : d;
  };
  return { centre, u: axis(order[0]!), v: axis(order[1]!) };
}

/** The strata are looked at from a little above, so the sheet at each date can be seen into. */
export const STRATA = { phi: 1.15 } as const;

/** How far outside the body of the map a stray chunk may sit, as a share of the body's radius. */
const STRAY = 0.15;

/** A circle lying flat at height `y`, as short straight pieces. */
function hoop(y: number, r: number, out: number[], segments = 72): void {
  for (let k = 0; k < segments; k++) {
    const a = (k / segments) * 2 * Math.PI;
    const b = ((k + 1) / segments) * 2 * Math.PI;
    out.push(r * Math.cos(a), y, r * Math.sin(a), r * Math.cos(b), y, r * Math.sin(b));
  }
}

/**
 * When each topic was alive: the map laid flat, and the date rising through it, oldest at the
 * bottom. A topic that was talked about for a week is a thin layer; one that keeps coming back is
 * a column; a new subject starts a patch of floor that had nothing under it.
 *
 * The map has three directions and the floor has two, so the map is flattened onto the sheet
 * that keeps the most of its shape (`widestPlane`). The few chunks that lie far outside the body
 * of the map are pulled in to just beyond its edge, so they do not shrink everything else. A
 * hoop marks each month, named on one upright line. It has depth: it is turned, not read flat.
 */
export function arrangeStrata(input: ArrangeInput, aspect: number): Arrangement {
  const { n, ts, home } = input;
  const room = boxFor(aspect);
  const lean = { sin: Math.sin(STRATA.phi), cos: Math.cos(STRATA.phi) };
  // Seen from above, the floor's depth takes some of the screen's height. The stack is at least
  // as tall as it is wide, and on a narrow screen it leaves room for the dates beside it.
  const radius = Math.min(room.halfW * 0.86, room.halfH / (lean.sin + lean.cos));
  const halfH = (room.halfH - radius * lean.cos) / lean.sin;
  const body = radius / (1 + STRAY) / 1.05; // the hoops run just outside the furthest stray

  const t0 = n ? ts[0]! : 0;
  const span = Math.max(1, (n ? ts[n - 1]! : 1) - t0);
  const height = (t: number) => -halfH + 2 * halfH * Math.min(1, Math.max(0, (t - t0) / span));
  const targets = new Float32Array(n * 3);
  const floor = new Float32Array(n * 2);
  if (home) {
    const plane = widestPlane(home, n);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        const d = home[i * 3 + k]! - plane.centre[k]!;
        floor[i * 2] = floor[i * 2]! + d * plane.u[k]!;
        floor[i * 2 + 1] = floor[i * 2 + 1]! + d * plane.v[k]!;
      }
    }
  } else {
    // No map to lay flat: an even disc, so the layers can still be seen.
    for (let i = 0; i < n; i++) {
      const r = Math.sqrt((i * 0.6180339887) % 1);
      floor[i * 2] = r * Math.cos(i * GOLDEN_ANGLE);
      floor[i * 2 + 1] = r * Math.sin(i * GOLDEN_ANGLE);
    }
  }
  // The body of the map is everything but its furthest few chunks.
  const reach = Float32Array.from({ length: n }, (_, i) => Math.hypot(floor[i * 2]!, floor[i * 2 + 1]!)).sort();
  const far = reach[Math.min(n - 1, Math.floor(n * 0.97))] ?? 0;
  // A map that is a single spot has no shape to keep: everything stands on the middle of the floor.
  const edge = far > 1e-6 ? far : Infinity;
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(floor[i * 2]!, floor[i * 2 + 1]!) / edge;
    const kept = r <= 1 ? r : 1 + STRAY * (1 - Math.exp((1 - r) / 0.5));
    const scale = r > 0 ? (body * kept) / (r * edge) : 0;
    targets[i * 3] = floor[i * 2]! * scale;
    targets[i * 3 + 1] = height(ts[i]!);
    // The second direction runs away from the viewer, so from above the sheet reads the right way round.
    targets[i * 3 + 2] = -floor[i * 2 + 1]! * scale;
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  const rim = radius / 1.05;
  hoop(-halfH, rim, lines);
  hoop(halfH, rim, lines);
  lines.push(-rim, -halfH, 0, -rim, halfH, 0); // the line the dates are written on
  if (n > 1) {
    for (const tick of calendarTicks(t0, t0 + span)) {
      const y = height(tick.t);
      if (y <= -halfH + 1e-6 || y >= halfH - 1e-6) continue;
      hoop(y, rim, lines);
      marks.push({ text: tick.text, at: [-rim, y, 0], kind: 'tick', anchor: 'middle' });
    }
  }
  return { targets, box: { halfW: radius, halfH, halfD: radius }, view: { phi: STRATA.phi }, pitch: 0, faceOn: false, marks, lines: Float32Array.from(lines) };
}

// ---- ties -------------------------------------------------------------------------------------

/** How many of each chunk's nearest neighbours in the index are drawn as links, in the map and in ties. */
export const LINKS_DRAWN = 4;

/** What the links drawn say about the projects. A link runs from a chunk to one of its neighbours. */
export interface Ties {
  /** Links drawn from each project's chunks. */
  total: Uint32Array;
  /** Of those, the ones that end in another project. */
  leaving: Uint32Array;
  /** Links between each pair of projects, both directions together: `between[a * projects + b]`. */
  between: Uint32Array;
  /** Every link drawn. */
  links: number;
  /** The links that join two different projects. */
  cross: number;
}

/**
 * True when a link from a chunk in project `a` to one in project `b` joins two projects. A chunk
 * that no project could be proven for is in neither, so a link to or from one says nothing here.
 */
export function joinsProjects(a: number, b: number, unsorted: number | undefined): boolean {
  return a !== b && a !== unsorted && b !== unsorted;
}

/**
 * Counts the links drawn: per project, and between each pair. The links are the index's own, the
 * first `drawn` neighbours of each chunk, so two projects are tied when the index holds a chunk
 * of one as a near neighbour of a chunk of the other. Nothing here is worked out afresh.
 */
export function projectTies(input: ArrangeInput, drawn = LINKS_DRAWN): Ties {
  const { n, project, knn } = input;
  const projects = input.projectNames.length;
  const width = input.knnWidth ?? 0;
  const ties: Ties = { total: new Uint32Array(projects), leaving: new Uint32Array(projects), between: new Uint32Array(projects * projects), links: 0, cross: 0 };
  if (!knn || width <= 0) return ties;
  for (let i = 0; i < n; i++) {
    const a = project[i]!;
    for (let j = 0; j < Math.min(drawn, width); j++) {
      const k = knn[i * width + j]!;
      if (k === i || !(k < n)) continue; // an empty place in the index's list
      const b = project[k]!;
      ties.links++;
      if (a < projects) ties.total[a] = ties.total[a]! + 1;
      if (!joinsProjects(a, b, input.unsorted) || a >= projects || b >= projects) continue;
      ties.cross++;
      ties.leaving[a] = ties.leaving[a]! + 1;
      ties.between[a * projects + b] = ties.between[a * projects + b]! + 1;
      ties.between[b * projects + a] = ties.between[b * projects + a]! + 1;
    }
  }
  return ties;
}

/**
 * Shares a circle out as arcs, clockwise from the top, one for every count above zero, with a
 * gap after each. An arc is as long as its count's share, but never shorter than `least`, so the
 * smallest can still be seen and pointed at; the larger ones give up the room. Angles in radians.
 */
export function ringArcs(counts: ArrayLike<number>, opts: { gap: number; least: number }): { from: Float64Array; to: Float64Array } {
  const from = new Float64Array(counts.length);
  const to = new Float64Array(counts.length);
  const shown = Array.from({ length: counts.length }, (_, p) => p).filter((p) => counts[p]! > 0);
  if (shown.length === 0) return { from, to };
  // One arc is the whole circle. Too many to give each its gap: the gaps take half the circle at most.
  const gap = shown.length === 1 ? 0 : Math.min(opts.gap, Math.PI / shown.length);
  const room = 2 * Math.PI - gap * shown.length;
  const least = Math.min(opts.least, room / shown.length);
  // Those too small for their share get `least`; the rest share what is left, and so on until it holds.
  const small = new Set<number>();
  let rest = 0;
  for (;;) {
    rest = shown.reduce((sum, p) => (small.has(p) ? sum : sum + counts[p]!), 0);
    const left = room - least * small.size;
    const more = shown.filter((p) => !small.has(p) && (counts[p]! / rest) * left < least);
    if (more.length === 0) break;
    for (const p of more) small.add(p);
  }
  let at = gap / 2;
  for (const p of shown) {
    from[p] = at;
    to[p] = at + (small.has(p) ? least : (counts[p]! / rest) * (room - least * small.size));
    at = to[p]! + gap;
  }
  // The ones with nothing sit, with no length, where the ring ends.
  for (let p = 0; p < counts.length; p++) if (!(counts[p]! > 0)) from[p] = to[p] = 2 * Math.PI;
  return { from, to };
}

/**
 * The ring: the gap after each arc and the shortest an arc may be, in radians; how thick the band
 * of chunks is, as a share of the ring's radius; how far out a name written inside it sits; and
 * the shortest arc, in radians, that gets a name in there.
 */
export const RING = { gap: 0.035, least: 0.05, band: 0.16, within: 0.66, named: 0.2 } as const;

/**
 * Which projects talk about the same things. Every project is an arc of one ring, as long as its
 * share of the chunks, and its chunks fill the arc in the order they were said. The links the map
 * draws between near neighbours are drawn here only where they join two different projects, so
 * they cross the circle: many lines between two arcs means the index keeps finding one project's
 * chunks next to the other's. By each name is the share of that project's links that leave it.
 *
 * `lettering` says how much room names take on this screen. Where a name will not fit outside
 * the ring, on a narrow screen, it is written just inside it.
 */
export function arrangeTies(input: ArrangeInput, aspect: number, lettering?: Lettering): Arrangement {
  const { n, project, projectNames } = input;
  const projects = projectNames.length;
  const box = boxFor(aspect);
  const type = lettering ?? { letter: 0.03, pad: 0.07 };
  const count = new Uint32Array(projects);
  for (let i = 0; i < n; i++) if (project[i]! < projects) count[project[i]!] = count[project[i]!]! + 1;
  const ties = projectTies(input);
  const share = (p: number) => (p === input.unsorted || ties.total[p] === 0 ? undefined : `${Math.round((100 * ties.leaving[p]!) / ties.total[p]!)}% out`);
  const widthOf = (p: number) => (islandName(projectNames, p).length + (share(p)?.length ?? 0) + 1) * type.letter + Math.max(0, type.pad);

  // The ring is as large as the screen's short side allows, less a line of names above and below.
  // On a wide screen that leaves the names their room at the sides. On a narrow one it does not,
  // and the ring takes the width anyway: a small ring with its names beside it shows nothing.
  const line = 3.2 * type.letter;
  const outer = Math.max(0.3, Math.min(box.halfH - line, box.halfW * 0.93));
  const inner = outer * (1 - RING.band);
  const arcs = ringArcs(count, RING);

  // Seats: columns along each arc, rows across the band, as large as lets every project fit its arc.
  const band = outer - inner;
  const length = (p: number) => (arcs.to[p]! - arcs.from[p]!) * inner;
  let around = 0;
  for (let p = 0; p < projects; p++) around += length(p);
  let pitch = Math.min(0.03, 0.96 * Math.sqrt((around * band) / Math.max(1, n)));
  let rows = 1;
  for (let tries = 0; tries < 400; tries++) {
    rows = Math.max(1, Math.floor(band / pitch));
    let fits = true;
    for (let p = 0; p < projects && fits; p++) fits = Math.ceil(count[p]! / rows) * pitch <= length(p) + 1e-9;
    if (fits) break;
    pitch *= 0.97;
  }
  const targets = new Float32Array(n * 3);
  const placed = new Uint32Array(projects);
  for (let i = 0; i < n; i++) {
    const p = project[i]!;
    if (!(p < projects)) continue;
    const k = placed[p]!;
    placed[p] = k + 1;
    const cols = Math.ceil(count[p]! / rows);
    // Spread along the arc, but a handful of chunks stay together in its middle.
    const step = Math.min((arcs.to[p]! - arcs.from[p]!) / cols, (2 * pitch) / inner);
    const angle = (arcs.from[p]! + arcs.to[p]!) / 2 + (Math.floor(k / rows) + 0.5 - cols / 2) * step;
    const r = inner + ((k % rows) + 0.5) * (band / rows);
    targets[i * 3] = r * Math.sin(angle);
    targets[i * 3 + 1] = r * Math.cos(angle);
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  for (let p = 0; p < projects; p++) {
    if (count[p] === 0) continue;
    // A thin line just outside each arc, so even an arc of one chunk can be seen to be there.
    const pieces = Math.max(1, Math.ceil((arcs.to[p]! - arcs.from[p]!) / 0.06));
    const edge = outer + 0.5 * pitch + 0.012;
    for (let k = 0; k < pieces; k++) {
      const a = arcs.from[p]! + ((arcs.to[p]! - arcs.from[p]!) * k) / pieces;
      const b = arcs.from[p]! + ((arcs.to[p]! - arcs.from[p]!) * (k + 1)) / pieces;
      lines.push(edge * Math.sin(a), edge * Math.cos(a), 0, edge * Math.sin(b), edge * Math.cos(b), 0);
    }
    const mid = (arcs.from[p]! + arcs.to[p]!) / 2;
    const side = Math.sin(mid);
    const width = widthOf(p);
    const out = edge + 0.035;
    let at: [number, number, number] = [out * side, out * Math.cos(mid), 0];
    let anchor: Mark['anchor'] = side > 0.25 ? 'start' : side < -0.25 ? 'end' : 'middle';
    let inside = false;
    if (anchor === 'middle') {
      // Above or below the ring: centred on its arc, moved along only as far as keeps it on screen.
      const reach = Math.max(0, box.halfW - width / 2);
      at = [Math.min(reach, Math.max(-reach, at[0])), at[1] + Math.sign(at[1]) * line * 0.25, 0];
    } else if (Math.abs(at[0]) + width > box.halfW) {
      // No room beside the ring: inside it, on the way from the arc to the middle, and the name
      // alone, because there is little room in there and the lines are what it is for. For the
      // same reason only the longer arcs are named there.
      if (arcs.to[p]! - arcs.from[p]! < RING.named) continue;
      at = [RING.within * inner * side, RING.within * inner * Math.cos(mid), 0];
      anchor = 'middle';
      inside = true;
    }
    marks.push({ text: islandName(projectNames, p), ...(inside ? {} : { note: share(p) }), at, kind: 'name', anchor, project: p, weight: count[p]!, ...(p === input.unsorted ? { leftover: true } : {}) });
  }
  return { targets, box, pitch, faceOn: true, ties: true, marks, lines: Float32Array.from(lines) };
}

// ---- echoes -----------------------------------------------------------------------------------

/** One thing that was said again and again: the particles it was said in. */
export interface EchoGroup {
  particles: ArrayLike<number>;
}

/** How many repeated things get a row of their own. */
export const ECHO_ROWS = 12;

export interface EchoRows {
  /** The row each particle is in, counted from the top, or -1 for one that is in no row. */
  rowOf: Int32Array;
  /** Which group each row stands for. */
  groups: number[];
  /** How many particles each row holds. */
  counts: number[];
  /** How many particles are in no row. */
  rest: number;
}

/**
 * Shares the particles out between the rows. Groups are taken in the order given, and each gets a
 * row until there are `rows` of them. A particle that two groups name goes to the first of them,
 * because a particle can only be in one place. A group left with nothing by that gets no row.
 */
export function echoRows(n: number, groups: readonly EchoGroup[], rows = ECHO_ROWS): EchoRows {
  const rowOf = new Int32Array(n).fill(-1);
  const shown: number[] = [];
  const counts: number[] = [];
  let placed = 0;
  for (let g = 0; g < groups.length && shown.length < rows; g++) {
    const { particles } = groups[g]!;
    let count = 0;
    for (let k = 0; k < particles.length; k++) {
      const p = particles[k]!;
      if (!Number.isInteger(p) || p < 0 || p >= n || rowOf[p] !== -1) continue;
      rowOf[p] = shown.length;
      count++;
    }
    if (count === 0) continue;
    shown.push(g);
    counts.push(count);
    placed += count;
  }
  return { rowOf, groups: shown, counts, rest: n - placed };
}

/**
 * How the height is shared out: the rows get `rows` of it between them but no row more than
 * `row`, and the strip gets what is left. `step` is the gap between a row's points where there is
 * room for it, whatever the strip's is, and `loud` is the most that gap may be of the strip's.
 */
export const ECHO = { rows: 0.72, row: 0.14, step: 0.03, loud: 4 } as const;

/**
 * When each repeated thing came back: one row for each, with time running left to right on the
 * same weekly bars as the timeline. Every other chunk is in one strip along the bottom, so a row
 * can be read against how busy that week was.
 *
 * The rows hold a few dozen points and the strip holds thousands, so they are not drawn alike. A
 * row's points are larger and spaced to match, and the strip is marked quiet, which draws it
 * fainter. The marks are numbers and counts only: what a row repeats is text, and text is shown
 * in the panel a row's number opens, never on the picture.
 */
export function arrangeEchoes(input: ArrangeInput, aspect: number, groups: readonly EchoGroup[], lettering?: Lettering, rows = ECHO_ROWS): Arrangement {
  const { n, ts } = input;
  const box = boxFor(aspect);
  const { halfW, halfH } = box;
  const width = 2 * halfW;
  const height = 2 * halfH;
  const placed = echoRows(n, groups, rows);
  const shown = placed.groups.length;
  const label = (row: number) => `#${placed.groups[row]! + 1}`;
  const figure = (count: number) => count.toLocaleString('en-US');

  // Room on the left for the rows' numbers, which are drawn at one size whatever the window's.
  const type = lettering ?? { letter: 0.03, pad: 0.07 };
  let numberLetters = 0;
  let countLetters = 0;
  for (let r = 0; r < shown; r++) {
    numberLetters = Math.max(numberLetters, label(r).length);
    countLetters = Math.max(countLetters, figure(placed.counts[r]!).length);
  }
  const plain = shown ? numberLetters * type.letter + type.pad : 0;
  const counted = shown ? (numberLetters + countLetters) * type.letter + type.pad : 0;
  // Where the numbers and their counts would take too much of a narrow picture, the counts go.
  const withCounts = counted <= 0.18 * width;
  const gutter = Math.min(0.3 * width, withCounts ? counted : plain);
  const left = -halfW + gutter;

  const axis = timeBins(ts);
  const binW = (halfW - left) / axis.bins;
  const usable = binW * 0.84; // the rest is the gap between bars
  const tickBand = 0.06 * height; // room under the strip for the dates
  const open = height - tickBand;
  const rowH = shown ? Math.min((ECHO.rows * open) / shown, ECHO.row * open) : 0;
  // Between the last row and the strip: a line of room, where the strip is named.
  const gap = shown ? Math.max(0.05 * open, 3 * type.letter) : 0;
  const stripH = Math.max(0.1 * open, open - shown * rowH - gap);
  const stripRoom = stripH * 0.92;
  const rowRoom = rowH * 0.74;

  const stripCount = new Uint32Array(axis.bins);
  const rowCount = new Uint32Array(Math.max(1, shown) * axis.bins);
  let stripPeak = 0;
  let rowPeak = 0;
  for (let i = 0; i < n; i++) {
    const bin = binOf(ts[i]!, axis);
    const row = placed.rowOf[i]!;
    if (row < 0) stripPeak = Math.max(stripPeak, ++stripCount[bin]!);
    else rowPeak = Math.max(rowPeak, ++rowCount[row * axis.bins + bin]!);
  }

  // One spacing for the strip, so the area of a bar is its count: of every width in dots that
  // lets the fullest bar fit, the one that leaves the dots largest. A row's fullest bar must fit
  // its row at that spacing too.
  let pitch = 0;
  let cols = 1;
  for (let c = 1; c <= 64; c++) {
    const fits = Math.min(0.05, usable / c, stripRoom / Math.max(1, Math.ceil(stripPeak / c)), shown ? rowRoom / Math.max(1, Math.ceil(rowPeak / c)) : Infinity);
    if (fits > pitch) {
      pitch = fits;
      cols = c;
    }
  }
  // The rows are sparse, so their points get a gap of their own: the same on any history, however
  // crowded its strip is, and smaller only where a row's fullest bar would not fit otherwise.
  let loud = 1;
  let rowCols = cols;
  for (let l = Math.min(ECHO.loud, ECHO.step / pitch); l > 1 && shown > 0; l -= 0.1) {
    const across = Math.max(1, Math.floor(usable / (l * pitch) + 1e-9));
    if (Math.ceil(rowPeak / across) * l * pitch > rowRoom) continue;
    loud = l;
    rowCols = across;
    break;
  }
  const step = loud * pitch;

  const stripFloor = -halfH + tickBand;
  /** The line a row's points stand on. Row 0 is the top one. */
  const baseline = (row: number) => halfH - (row + 1) * rowH + 0.14 * rowH;
  const targets = new Float32Array(n * 3);
  const quiet = new Uint8Array(n);
  stripCount.fill(0);
  rowCount.fill(0);
  for (let i = 0; i < n; i++) {
    const bin = binOf(ts[i]!, axis);
    const row = placed.rowOf[i]!;
    const x0 = left + bin * binW;
    if (row < 0) {
      const k = stripCount[bin]!++;
      quiet[i] = shown ? 1 : 0;
      targets[i * 3] = x0 + (binW - cols * pitch) / 2 + ((k % cols) + 0.5) * pitch;
      targets[i * 3 + 1] = stripFloor + (Math.floor(k / cols) + 0.5) * pitch;
    } else {
      const k = rowCount[row * axis.bins + bin]!++;
      targets[i * 3] = x0 + (binW - rowCols * step) / 2 + ((k % rowCols) + 0.5) * step;
      targets[i * 3 + 1] = baseline(row) + (Math.floor(k / rowCols) + 0.5) * step;
    }
  }

  const marks: Mark[] = [];
  const lines: number[] = [];
  for (let r = 0; r < shown; r++) {
    const count = placed.counts[r]!;
    // Level with the row's first line of points.
    marks.push({ text: label(r), ...(withCounts ? { note: figure(count) } : {}), at: [-halfW, baseline(r) + step / 2, 0], kind: 'row', anchor: 'start', pick: placed.groups[r]!, weight: count });
    lines.push(left, baseline(r), 0, halfW, baseline(r), 0);
  }
  if (shown) marks.push({ text: 'everything else', note: figure(placed.rest), at: [left, stripFloor + stripH + gap / 2, 0], kind: 'tick', anchor: 'start' });
  lines.push(left, stripFloor, 0, halfW, stripFloor, 0);
  const span = axis.bins * axis.binSeconds;
  for (const tick of calendarTicks(axis.t0, axis.t0 + span)) {
    const x = left + ((tick.t - axis.t0) / span) * (halfW - left);
    marks.push({ text: tick.text, at: [x, -halfH + tickBand * 0.4, 0], kind: 'tick', anchor: 'middle' });
    lines.push(x, stripFloor, 0, x, halfH, 0);
  }

  return { targets, box, pitch, faceOn: true, marks, lines: Float32Array.from(lines), ...(shown ? { quiet, loud } : {}) };
}

/** One line under the tabs saying what the current arrangement shows. `echoes` is what the echoes view was built from. */
export function arrangeNote(name: ArrangeName, input: ArrangeInput, echoes?: readonly EchoGroup[]): string {
  if (name === 'echoes') {
    const { groups, rest } = echoRows(input.n, echoes ?? []);
    const things = groups.length === 1 ? 'the thing you repeat most' : `each of the ${groups.length} things you repeat most`;
    return `one row for ${things}, by date, left to right. Click a row's number to read it. Below: the other ${rest.toLocaleString('en-US')} chunks.`;
  }
  if (name === 'ties') {
    const { links, cross } = projectTies(input);
    return `one arc per project, sized by its chunks. A line is a link between near neighbours that joins two projects: ${cross.toLocaleString('en-US')} of ${links.toLocaleString('en-US')}. By each name: the share of its links that leave it.`;
  }
  if (name === 'strata') return 'the map laid flat, with the date rising through it: oldest at the bottom, newest on top. A column is a topic that kept coming back. Drag to turn it.';
  if (name === 'clock') return `by time of day, round a 24-hour dial with midnight at the top. Further out is a later date. Times are in ${input.zone ?? 'UTC'}.`;
  if (name === 'around') return 'around the selected chunk: the nearer the centre, the more alike. Rings are similarity, where 1 is identical. Each chunk keeps the direction it lies in on the map.';
  if (name === 'sessions') {
    const { count } = sessionDiscs(input);
    const longest = count.reduce((a, c) => Math.max(a, c), 0);
    const talks = count.length === 1 ? '1 conversation' : `${count.length.toLocaleString('en-US')} conversations`;
    return `one disc per conversation, in the order they began, filled from the centre out. Its area is its length. ${talks}, the longest ${longest.toLocaleString('en-US')} chunks.`;
  }
  if (name === 'projects') return 'one island per project, largest first. Its area is its number of chunks, and inside it keeps its shape from the map.';
  if (name === 'timeline') {
    const per = timeBins(input.ts).binSeconds / WEEK;
    return `by date, left to right. One lane per project, and each bar is ${per === 1 ? 'a week' : `${per} weeks`}.`;
  }
  return 'by meaning: messages that say similar things sit together.';
}
