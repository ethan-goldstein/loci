/**
 * The story of a history: a second deck of cards for the tour's machinery. The first tour explains
 * how the search works. This one walks through the arrangements and says, in each, one thing
 * counted from the points on screen.
 *
 * Everything here is a number, a date or the name of a project. What was said never comes into
 * it: `storyFacts` is not given the words, only when each chunk was said, in which conversation
 * and for which project. A unit test holds it to that.
 */

import { WEEK, projectTies } from './arrange.ts';
import type { ArrangeInput, ArrangeName } from './arrange.ts';
import type { Card } from './tour-logic.ts';

/** What the page knows beyond the points themselves. */
export interface StoryExtra {
  demo: boolean;
  /**
   * The things that keep being said, most repeated first: for each, in how many conversations
   * and how many times. Counts only. Null when that list has not been worked out.
   */
  repeats: { sessions: number; times: number }[] | null;
  /** On a sorted history: how many chunks came by their project in each way, by code. */
  placed?: readonly number[];
}

export interface StoryFacts {
  demo: boolean;
  n: number;
  sessions: number;
  /** Projects, not counting the group for what belongs to none. */
  projects: number;
  /** First and last day, and how many days that is, both ends counted. */
  from: string;
  to: string;
  days: number;
  /** The seven days with the most chunks, counted in weeks from the first chunk. */
  week: { start: string; count: number; typical: number; first: number; last: number } | null;
  /** The largest project, and the share the three largest hold between them. */
  largest: { name: string; count: number; share: string; three: string | null } | null;
  /** Chunks that belong to no project, on a sorted history that has such a group. */
  loose: number;
  /** The conversation with the most chunks. */
  longest: { session: number; chunks: number; date: string; project: string; typical: number } | null;
  /** The hour of the day with the most chunks, and the share said late at night. */
  hours: { hour: number; share: string; late: string; zone: string } | null;
  /** The two projects with the most links between them. */
  tie: { a: number; b: number; names: [string, string]; links: number; cross: number; total: number } | null;
  /** Null when the list has not been worked out. `things` is 0 when it has and found nothing. */
  repeats: { things: number; sessions: number; times: number } | null;
  /** On a sorted history: the share proven, the share placed with less to go on, the share not placed. */
  sure: { proven: string; less: string; none: string } | null;
}

const day = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 10);
const num = (x: number) => x.toLocaleString('en-US');

/** A share as people say it: a whole percentage, and never "0%" for something that is there. */
export function share(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0%';
  const p = (100 * part) / whole;
  if (p < 0.5) return 'under 1%';
  if (part < whole && p >= 99.5) return 'over 99%';
  return `${Math.round(p)}%`;
}

/** Which of the day's twenty-four hours a moment falls in, by the clock the history is read with. */
export const hourBin = (hourOf: (unixSeconds: number) => number, unixSeconds: number) => Math.min(23, Math.max(0, Math.floor(hourOf(unixSeconds))));

/** The middle value. Zero for an empty list. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** Counts everything the cards say. Pure: the same history gives the same facts. */
export function storyFacts(input: ArrangeInput, extra: StoryExtra): StoryFacts {
  const { n, ts, project, projectNames } = input;
  const real = projectNames.length - (input.unsorted === undefined ? 0 : 1);
  const t0 = n > 0 ? ts[0]! : 0;
  const t1 = n > 0 ? ts[n - 1]! : 0;

  // Weeks are seven days counted from the first chunk, whatever the width of a bar in the chart.
  let week: StoryFacts['week'] = null;
  if (n > 0) {
    const counts = new Map<number, { count: number; first: number; last: number }>();
    for (let i = 0; i < n; i++) {
      const w = Math.floor((ts[i]! - t0) / WEEK);
      const seen = counts.get(w);
      if (seen) {
        seen.count++;
        seen.last = i;
      } else counts.set(w, { count: 1, first: i, last: i });
    }
    let best = -1;
    for (const [w, c] of counts) if (best < 0 || c.count > counts.get(best)!.count || (c.count === counts.get(best)!.count && w < best)) best = w;
    const top = counts.get(best)!;
    week = { start: day(t0 + best * WEEK), count: top.count, typical: median([...counts.values()].map((c) => c.count)), first: top.first, last: top.last };
  }

  const perProject = new Array<number>(projectNames.length).fill(0);
  for (let i = 0; i < n; i++) if (project[i]! < perProject.length) perProject[project[i]!]!++;
  const sized = perProject.map((count, index) => ({ count, index })).filter((p) => p.index !== input.unsorted && p.count > 0);
  sized.sort((a, b) => b.count - a.count || a.index - b.index);
  const largest: StoryFacts['largest'] =
    sized.length === 0
      ? null
      : {
          name: projectNames[sized[0]!.index]!,
          count: sized[0]!.count,
          share: share(sized[0]!.count, n),
          three: sized.length > 3 ? share(sized[0]!.count + sized[1]!.count + sized[2]!.count, n) : null,
        };

  // Conversations: how many chunks each has, when it began and which project most of it is in.
  let longest: StoryFacts['longest'] = null;
  let sessions = n > 0 ? 1 : 0;
  if (n > 0 && input.session) {
    const talks = new Map<number, { chunks: number; began: number; projects: Map<number, number> }>();
    for (let i = 0; i < n; i++) {
      const s = input.session[i]!;
      let talk = talks.get(s);
      if (!talk) talks.set(s, (talk = { chunks: 0, began: ts[i]!, projects: new Map() }));
      talk.chunks++;
      talk.projects.set(project[i]!, (talk.projects.get(project[i]!) ?? 0) + 1);
    }
    sessions = talks.size;
    let best = -1;
    for (const [s, talk] of talks) if (best < 0 || talk.chunks > talks.get(best)!.chunks || (talk.chunks === talks.get(best)!.chunks && s < best)) best = s;
    const top = talks.get(best)!;
    let home = -1;
    for (const [p, count] of top.projects) if (home < 0 || count > top.projects.get(home)! || (count === top.projects.get(home)! && p < home)) home = p;
    longest = { session: best, chunks: top.chunks, date: day(top.began), project: projectNames[home] ?? '?', typical: median([...talks.values()].map((t) => t.chunks)) };
  }

  let hours: StoryFacts['hours'] = null;
  if (n > 0 && input.hourOf) {
    const perHour = new Array<number>(24).fill(0);
    let late = 0;
    for (let i = 0; i < n; i++) {
      const h = hourBin(input.hourOf, ts[i]!);
      perHour[h]!++;
      if (h >= 22 || h < 6) late++;
    }
    let best = 0;
    for (let h = 1; h < 24; h++) if (perHour[h]! > perHour[best]!) best = h;
    hours = { hour: best, share: share(perHour[best]!, n), late: share(late, n), zone: input.zone ?? 'local time' };
  }

  let tie: StoryFacts['tie'] = null;
  const ties = projectTies(input);
  if (ties.cross > 0) {
    const projects = projectNames.length;
    let a = 0;
    let b = 0;
    for (let i = 0; i < projects; i++) for (let j = i + 1; j < projects; j++) if (ties.between[i * projects + j]! > ties.between[a * projects + b]!) [a, b] = [i, j];
    if (ties.between[a * projects + b]! > 0) tie = { a, b, names: [projectNames[a]!, projectNames[b]!], links: ties.between[a * projects + b]!, cross: ties.cross, total: ties.links };
  }

  const repeats = extra.repeats === null ? null : { things: extra.repeats.length, sessions: extra.repeats[0]?.sessions ?? 0, times: extra.repeats[0]?.times ?? 0 };

  let sure: StoryFacts['sure'] = null;
  if (extra.placed && n > 0) {
    const [none = 0, proven = 0, ...rest] = extra.placed;
    sure = { proven: share(proven, n), less: share(rest.reduce((sum, count) => sum + count, 0), n), none: share(none, n) };
  }

  return {
    demo: extra.demo,
    n,
    sessions,
    projects: real,
    from: n > 0 ? day(t0) : '',
    to: n > 0 ? day(t1) : '',
    days: n > 0 ? Math.floor((t1 - t0) / 86400) + 1 : 0,
    week,
    largest,
    loose: input.unsorted === undefined ? 0 : (perProject[input.unsorted] ?? 0),
    longest,
    hours,
    tie,
    repeats,
    sure,
  };
}

/** A card of the story: what it says, and the arrangement it is said over. */
export interface StoryCard extends Card<StoryFacts> {
  key: 'all' | 'week' | 'project' | 'talk' | 'hours' | 'ties' | 'echoes' | 'sure' | 'end';
  view: ArrangeName;
  /** Left out of the deck when this says no. */
  when?: (f: StoryFacts) => boolean;
}

const s = (count: number, one: string, many: string) => `${num(count)} ${count === 1 ? one : many}`;
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;

export const STORY: StoryCard[] = [
  {
    key: 'all',
    view: 'map',
    title: 'Everything, in one picture',
    body: (f) => [
      `${s(f.n, 'chunk', 'chunks')} from ${s(f.sessions, 'conversation', 'conversations')} in ${s(f.projects, 'project', 'projects')}, over ${s(f.days, 'day', 'days')}: ${f.from} to ${f.to}.${f.demo ? ' This history is invented for the demo.' : ''}`,
      'This is the map. Chunks that mean similar things sit close together. The next cards lay the same points out in other ways, and each one says something counted from them.',
    ],
  },
  {
    key: 'week',
    view: 'timeline',
    title: 'The busiest week',
    body: (f) => [
      f.week ? `The seven days from ${f.week.start} were the busiest: ${s(f.week.count, 'chunk', 'chunks')}.${f.week.count > f.week.typical ? ` A typical week had ${num(f.week.typical)}.` : ''}` : 'There is nothing here yet to count.',
      'Here the points are laid out by date, left to right, with a lane for each project. The lit points are that week.',
    ],
  },
  {
    key: 'project',
    view: 'projects',
    title: 'Where the work went',
    body: (f) => [
      f.largest
        ? `${f.largest.name} is the largest project: ${s(f.largest.count, 'chunk', 'chunks')}, ${f.largest.share} of everything.${f.largest.three ? ` The three largest hold ${f.largest.three} between them.` : ''}`
        : 'No chunk here belongs to a project yet.',
      `Each project is an island, sized by its chunks.${f.loose > 0 ? ` ${s(f.loose, 'chunk', 'chunks')} could not be placed in any project and ${f.loose === 1 ? 'stands' : 'stand'} apart.` : ''}`,
    ],
  },
  {
    key: 'talk',
    view: 'sessions',
    title: 'The longest conversation',
    body: (f) => [
      f.longest ? `The longest conversation has ${s(f.longest.chunks, 'chunk', 'chunks')}. It began on ${f.longest.date}, in ${f.longest.project}. ${f.longest.chunks > f.longest.typical ? `A typical one has ${num(f.longest.typical)}.` : 'Most are that long.'}` : 'There are no conversations here yet.',
      'Each disc is one conversation, in the order they began. The lit one is the longest.',
    ],
  },
  {
    key: 'hours',
    view: 'clock',
    title: 'The hours kept',
    body: (f) => [
      f.hours
        ? `The busiest hour of the day starts at ${hour(f.hours.hour)} (${f.hours.zone}): ${f.hours.share} of all chunks fall in it. ${f.hours.late} were said after ten at night or before six in the morning.`
        : 'There is nothing here yet to count.',
      'On this dial the time of day goes round, with midnight at the top, and the date goes outward. The lit points are that hour.',
    ],
  },
  {
    key: 'ties',
    view: 'ties',
    title: 'Projects that share ground',
    body: (f) => [
      f.tie
        ? `${f.tie.names[0]} and ${f.tie.names[1]} are the closest pair: ${s(f.tie.links, 'link', 'links')} between near neighbours in the index run from one to the other. In all, ${num(f.tie.cross)} of ${num(f.tie.total)} links join two different projects.`
        : 'No link between near neighbours joins two different projects here. Each project keeps to itself.',
      'Each project is an arc of the ring. A line across it joins two chunks that are in different projects and mean similar things.',
    ],
  },
  {
    key: 'echoes',
    view: 'echoes',
    title: 'What keeps coming back',
    body: (f) =>
      f.repeats && f.repeats.things > 0
        ? [
            `${s(f.repeats.things, 'thing has', 'things have')} been said again and again in separate conversations. The one said most came up in ${s(f.repeats.sessions, 'conversation', 'conversations')}, ${s(f.repeats.times, 'time', 'times')} in all.`,
            'Each row is one of them, by date, and the top row is lit. What they say is not on this card. It is in the list under "what you keep repeating".',
          ]
        : [f.repeats ? 'Nothing has been said in enough separate conversations yet.' : 'What keeps being repeated has not been worked out for this history yet.', 'When there is something, this view gives each repeated thing a row, by date.'],
  },
  {
    key: 'sure',
    view: 'map',
    when: (f) => f.sure !== null,
    title: 'How sure the sorting is',
    body: (f) => [
      `${f.sure?.proven ?? '0%'} of the chunks are proven: the files they worked on are in their project. ${f.sure?.less ?? '0%'} were placed with less to go on, and ${f.sure?.none ?? '0%'} could not be placed at all.`,
      'The points are coloured by that here. Lighter blue is surer, and grey has no project.',
    ],
  },
  {
    key: 'end',
    view: 'map',
    title: 'That is the story so far',
    // Where the numbers came from, said exactly: most are counted here, and two kinds are read from what was saved earlier.
    body: (f) => [
      `Every number on these cards comes from this history. Most were counted in this page, from the same points you see.${f.repeats ? ' The repeats were read from what the repeat finder saved.' : ''}${f.sure ? ' How sure the sorting is was read from what the sort recorded.' : ''} None of them is typed in.`,
      'Keys 1 to 9 switch between these views. The row under the chart saves a picture of the one you are looking at, or copies a link to it.',
    ],
  },
];

/** The cards this history has something to say on, in order. */
export function storyCards(facts: StoryFacts): StoryCard[] {
  return STORY.filter((card) => card.when?.(facts) ?? true);
}
