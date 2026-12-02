/**
 * Labels the chunks of one session with the project each one was about.
 *
 * The unit is the exchange: one typed prompt and everything that followed it up to the next
 * prompt. The store has no finer timing than that (a reply is stored with the time it began), and
 * it is also the natural unit of intent: a prompt asks for something, and the work that follows
 * shows what it was.
 *
 * Each exchange is scored from its own tool calls. Writing a file counts most, then a command or a
 * repository address, then reading a file. A command that merely ran in the folder the session
 * was started in is not evidence at all: every command runs there unless it moves.
 *
 *   proven    the tool calls of this exchange point to one project (60% of the weight or more)
 *   shared    they touched several; the label is the one with most of the work. A tie is settled
 *             only by the work on either side of it, never by picking one
 *   follows   no work of its own, but the work around it leaves one answer:
 *               - it sits between two pieces of work on the same project, one of them at most
 *                 12 hours away;
 *               - or it is in the same sitting as the first or the last work of the session
 *                 (no break longer than an hour in between);
 *               - or the session was started in a project's folder and every piece of work in
 *                 it was on that project
 *   unsorted  anything else. Between two different projects, a tie nothing settles, loose files
 *             that belong to no project, or nothing at all.
 *
 * Nothing is guessed. An exchange with no evidence borrows a project only from the work right
 * around it, and the label says that it did.
 */

export const UNSORTED = 0;
export const PROVEN = 1;
export const SHARED = 2;
export const FOLLOWS = 3;
/** No transcript to read: the chunk keeps the project of the folder it was started in. */
export const AS_STARTED = 4;
export type Placed = typeof UNSORTED | typeof PROVEN | typeof SHARED | typeof FOLLOWS | typeof AS_STARTED;
export const PLACED_NAMES = ['unsorted', 'proven', 'shared', 'follows', 'as started'] as const;

/** The key of the group that holds chunks no project could be proven for. */
export const UNSORTED_KEY = '(unsorted)';

/** Evidence of work on files that belong to no project. It can win an exchange; the result is unsorted. */
export const LOOSE = '\u0000loose';
/** Several projects with exactly the same weight, and nothing next to the exchange to settle it. */
const TIED = '\u0000tied';

/** w: wrote a file. b: a command worked there. g: a repository address. r: read a file. */
export type Weight = 'w' | 'b' | 'g' | 'r';
const WEIGHT: Record<Weight, number> = { w: 5, b: 2, g: 2, r: 1 };
const PROVEN_SHARE = 0.6;
/** How far away work may be and still count as "next to" an exchange that sits between two pieces of it. */
const NEAR_MS = 12 * 3_600_000;
/** A longer silence than this ends a sitting. */
const BREAK_MS = 3_600_000;

export interface Evidence {
  ts: number;
  at: { key: string; how: Weight }[];
}

export interface ChunkTime {
  id: number;
  ts: number;
  human: boolean;
}

export interface Labelled {
  id: number;
  /** Project key, or null when unsorted. */
  key: string | null;
  placed: Placed;
}

/** One exchange as it was labelled: for checking a session by eye. It holds no text. */
export interface ExchangeLabel {
  /** When it began. */
  t: number;
  /** Stored chunks in it. */
  chunks: number;
  key: string | null;
  placed: Placed;
  /** What its own tool calls pointed to, heaviest first. */
  score: [key: string, weight: number][];
}

interface Exchange {
  /** When it began; the first one has no prompt of its own and begins at its first event or chunk. */
  t: number;
  /** The last thing seen in it. */
  end: number;
  /** The last tool call in it that points somewhere. */
  work: number;
  score: Map<string, number>;
  /** True when its own tool calls point somewhere. */
  solid: boolean;
  key: string | null;
  placed: Placed;
  /** The projects that share the top weight, when more than one does. */
  tied: string[] | null;
}

/** The largest index with `starts[i] <= t`, or 0. */
function at(starts: readonly number[], t: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * `home` is the project of the folder the session was started in, or null when that folder is
 * not a project.
 */
export function labelSession(chunks: readonly ChunkTime[], prompts: readonly number[], events: readonly Evidence[], home: string | null = null): Labelled[] {
  return labelExchanges(chunks, prompts, events, home).chunks;
}

export function labelExchanges(
  chunks: readonly ChunkTime[],
  prompts: readonly number[],
  events: readonly Evidence[],
  home: string | null = null,
): { chunks: Labelled[]; exchanges: ExchangeLabel[] } {
  if (chunks.length === 0) return { chunks: [], exchanges: [] };
  // An exchange begins at each typed prompt. Stored prompts are added in case the transcript and
  // the store disagree about one; the first exchange holds whatever came before any prompt.
  const bounds = [...new Set([...prompts, ...chunks.filter((c) => c.human).map((c) => c.ts)])].sort((a, b) => a - b);
  const starts = [-Infinity, ...bounds];
  const ex: Exchange[] = starts.map((t) => ({ t, end: t, work: t, score: new Map(), solid: false, key: null, placed: UNSORTED, tied: null }));

  // The first exchange has no prompt to date it by, so it is dated by the first thing in it.
  let firstSeen = Infinity;
  const held = new Array<number>(ex.length).fill(0);
  const exchangeOf = chunks.map((c) => at(starts, c.ts));
  for (const e of events) {
    const i = at(starts, e.ts);
    if (i === 0) firstSeen = Math.min(firstSeen, e.ts);
    const x = ex[i]!;
    x.end = Math.max(x.end, e.ts);
    for (const { key, how } of e.at) {
      x.score.set(key, (x.score.get(key) ?? 0) + WEIGHT[how]);
      x.solid = true;
      x.work = Math.max(x.work, e.ts);
    }
  }
  chunks.forEach((c, n) => {
    const i = exchangeOf[n]!;
    if (i === 0) firstSeen = Math.min(firstSeen, c.ts);
    held[i]!++;
    ex[i]!.end = Math.max(ex[i]!.end, c.ts);
  });
  ex[0]!.t = firstSeen;

  // What each exchange's own tool calls say.
  for (const x of ex) {
    if (!x.solid) continue;
    const ranked = [...x.score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const total = ranked.reduce((a, [, v]) => a + v, 0);
    const [top, weight] = ranked[0]!;
    const level = ranked.filter(([, v]) => v === weight).map(([key]) => key);
    if (level.length > 1) {
      x.key = TIED;
      x.tied = level;
    } else {
      x.key = top;
      x.placed = weight / total >= PROVEN_SHARE ? PROVEN : SHARED;
    }
  }

  // The nearest exchange with work of its own on each side. Each pass below reads a copy of what
  // the pass before decided, so the order in which exchanges are visited changes nothing.
  const solidAt = ex.flatMap((x, i) => (x.solid ? [i] : []));
  const sides = (i: number) => {
    let p = -1;
    let n = -1;
    for (const j of solidAt) {
      if (j < i) p = j;
      else if (j > i) {
        n = j;
        break;
      }
    }
    return { p, n };
  };
  const gap = (i: number, j: number) => (Number.isFinite(ex[i]!.t) && Number.isFinite(ex[j]!.t) ? Math.abs(ex[i]!.t - ex[j]!.t) : Infinity);

  // A tie is settled when exactly one of the tied projects is also the work right next to it.
  const first = ex.map((x) => x.key);
  for (const i of solidAt) {
    const x = ex[i]!;
    if (!x.tied) continue;
    const { p, n } = sides(i);
    const beside = new Set<string | null>();
    if (p >= 0 && gap(i, p) <= NEAR_MS) beside.add(first[p]!);
    if (n >= 0 && gap(i, n) <= NEAR_MS) beside.add(first[n]!);
    const matching = x.tied.filter((key) => key !== LOOSE && beside.has(key));
    if (matching.length === 1) {
      x.key = matching[0]!;
      x.placed = SHARED;
    }
  }

  // An exchange with no work of its own borrows from the work around it.
  const second = ex.map((x) => x.key);
  // A session started in a project's folder, with every piece of work in it on that project,
  // leaves one answer for all of its talk.
  const focused = home !== null && solidAt.length > 0 && solidAt.every((i) => second[i] === home);
  // True when no silence longer than a break separates exchange `from` from exchange `to`. After
  // an exchange with work, the silence is counted from its last tool call that points somewhere.
  const sameSitting = (from: number, to: number) => {
    for (let k = Math.min(from, to); k < Math.max(from, to); k++) {
      const a = ex[k]!;
      const b = ex[k + 1]!;
      const last = a.solid ? a.work : a.end;
      if (!Number.isFinite(last) || !Number.isFinite(b.t) || b.t - last > BREAK_MS) return false;
    }
    return true;
  };
  for (let i = 0; i < ex.length; i++) {
    const x = ex[i]!;
    if (x.solid) continue;
    const { p, n } = sides(i);
    let key: string | null = null;
    if (focused) key = home;
    else if (p >= 0 && n >= 0) {
      // Between two pieces of work: they must agree, and one of them must be close.
      if (second[p] === second[n] && Math.min(gap(i, p), gap(i, n)) <= NEAR_MS) key = second[p]!;
    } else if (p >= 0 || n >= 0) {
      // Before the first work of the session or after the last: only in the same sitting.
      const only = p >= 0 ? p : n;
      if (sameSitting(i, only)) key = second[only]!;
    }
    x.key = key;
    x.placed = FOLLOWS;
  }

  const none = (x: Exchange) => x.key === null || x.key === LOOSE || x.key === TIED;
  const labelled = chunks.map((c, n): Labelled => {
    const x = ex[exchangeOf[n]!]!;
    return none(x) ? { id: c.id, key: null, placed: UNSORTED } : { id: c.id, key: x.key, placed: x.placed };
  });
  const exchanges = ex.map((x, i): ExchangeLabel => ({
    t: x.t,
    chunks: held[i]!,
    key: none(x) ? null : x.key,
    placed: none(x) ? UNSORTED : x.placed,
    score: [...x.score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  }));
  return { chunks: labelled, exchanges };
}
