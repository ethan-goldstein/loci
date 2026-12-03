import { describe, expect, it } from 'vitest';
import { isArrange, utcHour } from '../../web/arrange.ts';
import type { ArrangeInput } from '../../web/arrange.ts';
import { STORY, share, storyCards, storyFacts } from '../../web/story-logic.ts';
import type { StoryExtra } from '../../web/story-logic.ts';

/**
 * A history small enough to count by hand. Ten chunks over fifteen days, in four conversations
 * and three projects, with one chunk that belongs to none. Every name here is invented.
 */
const DAY = 86400;
const START = Date.UTC(2026, 0, 5) / 1000; // a Monday, midnight in Greenwich
const at = (dayNumber: number, hours: number, minutes: number) => START + dayNumber * DAY + hours * 3600 + minutes * 60;
const small = (): ArrangeInput => ({
  n: 10,
  //   first week: three chunks      second week: six                                                        third: one
  ts: [at(0, 9, 0), at(0, 9, 40), at(1, 14, 0), at(7, 9, 5), at(7, 9, 15), at(7, 9, 30), at(7, 23, 10), at(7, 23, 50), at(8, 3, 0), at(14, 10, 0)],
  project: [0, 0, 0, 0, 0, 0, 0, 1, 2, 3],
  projectNames: ['atlas', 'harbor', 'kiln', 'Unsorted'],
  unsorted: 3,
  session: [0, 0, 0, 1, 1, 1, 1, 1, 2, 3],
  hourOf: utcHour,
  zone: 'UTC',
  // Two neighbours each. A chunk listed as its own neighbour is an empty place in the list.
  knnWidth: 2,
  knn: [1, 2, 1, 1, 2, 2, 7, 3, 4, 4, 5, 5, 6, 6, 3, 4, 7, 8, 0, 9],
});
const extra: StoryExtra = { demo: false, repeats: [{ sessions: 4, times: 9 }, { sessions: 3, times: 3 }], placed: [1, 6, 1, 2, 0] };

describe('the story of a history: what is counted', () => {
  it('counts a small history the way a person would by hand', () => {
    expect(storyFacts(small(), extra)).toEqual({
      demo: false,
      n: 10,
      sessions: 4,
      projects: 3,
      from: '2026-01-05',
      to: '2026-01-19',
      days: 15,
      // Weeks run from the first chunk. The second holds chunks 3 to 8. Weeks of 3, 6 and 1: the middle one is 3.
      week: { start: '2026-01-12', count: 6, typical: 3, first: 3, last: 8 },
      // Three projects, so "the three largest" would be all of them and is not said.
      largest: { name: 'atlas', count: 7, share: '70%', three: null },
      loose: 1,
      // Conversations of 3, 5, 1 and 1 chunks. The longest is mostly atlas, with one chunk of harbor.
      longest: { session: 1, chunks: 5, date: '2026-01-12', project: 'atlas', typical: 2 },
      // Five of ten chunks were said between nine and ten. Three were said late: 23:10, 23:50 and 03:00.
      hours: { hour: 9, share: '50%', late: '30%', zone: 'UTC' },
      // harbor to atlas twice and atlas to harbor once: three. kiln to harbor: one. Unsorted to atlas does not count.
      tie: { a: 0, b: 1, names: ['atlas', 'harbor'], links: 3, cross: 4, total: 7 },
      repeats: { things: 2, sessions: 4, times: 9 },
      sure: { proven: '60%', less: '30%', none: '10%' },
    });
  });

  it('is the same every time, and leaves what it was given alone', () => {
    const input = small();
    const before = JSON.stringify({ ...input, hourOf: undefined });
    expect(storyFacts(input, extra)).toEqual(storyFacts(small(), extra));
    expect(JSON.stringify({ ...input, hourOf: undefined })).toBe(before);
  });

  it('holds nothing but numbers, dates, shares and the names of projects', () => {
    // The facts are worked out from when, where and in which conversation. What was said is not an input.
    const input = small();
    const allowed = new Set<string>([...input.projectNames, 'UTC']);
    const walk = (value: unknown): void => {
      if (typeof value === 'string') {
        if (!allowed.has(value)) expect(value).toMatch(/^(\d{4}-\d{2}-\d{2}|\d{1,3}%|under 1%|over 99%)$/);
      } else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
      else expect(['number', 'boolean'].includes(typeof value) || value === null).toBe(true);
    };
    walk(storyFacts(input, extra));
  });

  it('says a share as a person would', () => {
    expect(share(0, 100)).toBe('0%');
    expect(share(5, 0)).toBe('0%');
    expect(share(1, 1000)).toBe('under 1%');
    expect(share(999, 1000)).toBe('over 99%');
    expect(share(1000, 1000)).toBe('100%');
    expect(share(1, 3)).toBe('33%');
    expect(share(2, 3)).toBe('67%');
  });

  it('copes with a history that has nothing in it, or one chunk', () => {
    const empty: ArrangeInput = { n: 0, ts: [], project: [], projectNames: [], session: [], hourOf: utcHour, zone: 'UTC' };
    const none = storyFacts(empty, { demo: true, repeats: null });
    expect(none).toMatchObject({ n: 0, sessions: 0, projects: 0, days: 0, week: null, largest: null, longest: null, hours: null, tie: null, repeats: null, sure: null, loose: 0 });
    for (const card of storyCards(none)) for (const line of card.body(none)) expect(line).not.toMatch(/undefined|NaN|null/);

    const one: ArrangeInput = { n: 1, ts: [at(3, 22, 30)], project: [0], projectNames: ['atlas'], session: [0], hourOf: utcHour, zone: 'UTC' };
    const single = storyFacts(one, { demo: false, repeats: [] });
    expect(single).toMatchObject({
      n: 1,
      sessions: 1,
      projects: 1,
      days: 1,
      from: '2026-01-08',
      to: '2026-01-08',
      week: { start: '2026-01-08', count: 1, typical: 1, first: 0, last: 0 },
      largest: { name: 'atlas', count: 1, share: '100%', three: null },
      longest: { session: 0, chunks: 1, project: 'atlas', typical: 1 },
      hours: { hour: 22, share: '100%', late: '100%' },
      tie: null,
      repeats: { things: 0, sessions: 0, times: 0 },
      sure: null,
    });
    for (const card of storyCards(single)) for (const line of card.body(single)) expect(line).not.toMatch(/undefined|NaN|null/);
    // With one week and one conversation there is no "typical" to set them against, so none is claimed.
    const says = (key: string) => STORY.find((card) => card.key === key)!.body(single)[0];
    expect(says('week')).toBe('The seven days from 2026-01-08 were the busiest: 1 chunk.');
    expect(says('talk')).toBe('The longest conversation has 1 chunk. It began on 2026-01-08, in atlas. Most are that long.');
  });

  it('says what share the three largest projects hold only when there are more than three', () => {
    const input = small();
    const five: ArrangeInput = { ...input, project: [0, 0, 0, 0, 1, 1, 2, 2, 3, 4], projectNames: ['atlas', 'harbor', 'kiln', 'lantern', 'mill'], unsorted: undefined };
    expect(storyFacts(five, extra).largest).toEqual({ name: 'atlas', count: 4, share: '40%', three: '80%' });
    expect(storyFacts(five, extra).loose).toBe(0);
    expect(storyFacts(five, extra).projects).toBe(5);
  });
});

describe('the story of a history: what the cards say', () => {
  const facts = storyFacts(small(), extra);
  const said = (key: string) => STORY.find((card) => card.key === key)!.body(facts);

  it('says each counted thing in a sentence', () => {
    expect(said('all')[0]).toBe('10 chunks from 4 conversations in 3 projects, over 15 days: 2026-01-05 to 2026-01-19.');
    expect(said('week')[0]).toBe('The seven days from 2026-01-12 were the busiest: 6 chunks. A typical week had 3.');
    expect(said('project')).toEqual(['atlas is the largest project: 7 chunks, 70% of everything.', 'Each project is an island, sized by its chunks. 1 chunk could not be placed in any project and stands apart.']);
    expect(said('talk')[0]).toBe('The longest conversation has 5 chunks. It began on 2026-01-12, in atlas. A typical one has 2.');
    expect(said('hours')[0]).toBe('The busiest hour of the day starts at 09:00 (UTC): 50% of all chunks fall in it. 30% were said after ten at night or before six in the morning.');
    expect(said('ties')[0]).toBe('atlas and harbor are the closest pair: 3 links between near neighbours in the index run from one to the other. In all, 4 of 7 links join two different projects.');
    expect(said('echoes')[0]).toBe('2 things have been said again and again in separate conversations. The one said most came up in 4 conversations, 9 times in all.');
    expect(said('sure')[0]).toBe('60% of the chunks are proven: the files they worked on are in their project. 30% were placed with less to go on, and 10% could not be placed at all.');
  });

  it('says so when a history is invented, when nothing is repeated and when no projects are tied', () => {
    const demo = storyFacts(small(), { ...extra, demo: true });
    expect(STORY[0]!.body(demo)[0]).toContain('This history is invented for the demo.');
    const echoes = STORY.find((card) => card.key === 'echoes')!;
    expect(echoes.body(storyFacts(small(), { ...extra, repeats: [] }))[0]).toBe('Nothing has been said in enough separate conversations yet.');
    expect(echoes.body(storyFacts(small(), { ...extra, repeats: null }))[0]).toBe('What keeps being repeated has not been worked out for this history yet.');
    const apart = storyFacts({ ...small(), knn: undefined, knnWidth: undefined }, extra);
    expect(apart.tie).toBeNull();
    expect(STORY.find((card) => card.key === 'ties')!.body(apart)[0]).toContain('Each project keeps to itself.');
  });

  it('is a deck in which every card names a real arrangement, and all nine views are not needed twice', () => {
    expect(new Set(STORY.map((card) => card.key)).size).toBe(STORY.length);
    for (const card of STORY) expect(isArrange(card.view)).toBe(true);
    expect(STORY[0]!.view).toBe('map');
    expect(STORY.at(-1)!.view).toBe('map');
    // Seven different views between the first card and the last: the story is a walk through them.
    expect(new Set(STORY.map((card) => card.view))).toEqual(new Set(['map', 'timeline', 'projects', 'sessions', 'clock', 'ties', 'echoes']));
    for (const card of STORY) {
      expect(card.title.length).toBeGreaterThan(0);
      expect(card.title.length).toBeLessThanOrEqual(34);
      const lines = card.body(facts);
      expect(lines.length).toBeGreaterThanOrEqual(1);
      expect(lines.length).toBeLessThanOrEqual(2);
      // Short enough for a card on a phone, and written plainly: no dashes used as punctuation.
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(260);
        expect(line).not.toMatch(/[—–]/);
      }
    }
  });

  it('leaves the card about sorting out of a history that was never sorted', () => {
    const sorted = storyCards(facts).map((card) => card.key);
    const never = storyCards(storyFacts(small(), { demo: false, repeats: [] })).map((card) => card.key);
    expect(sorted).toEqual(['all', 'week', 'project', 'talk', 'hours', 'ties', 'echoes', 'sure', 'end']);
    expect(never).toEqual(['all', 'week', 'project', 'talk', 'hours', 'ties', 'echoes', 'end']);
  });

  it('ends by saying where its numbers came from, and claims no more than that', () => {
    const last = (f: ReturnType<typeof storyFacts>) => storyCards(f).at(-1)!.body(f)[0]!;
    // Sorted and with repeats worked out: two kinds of number were read from what was saved earlier.
    expect(last(facts)).toBe(
      'Every number on these cards comes from this history. Most were counted in this page, from the same points you see. The repeats were read from what the repeat finder saved. How sure the sorting is was read from what the sort recorded. None of them is typed in.',
    );
    // Never sorted, and nothing worked out about repeats: everything on the cards was counted here.
    expect(last(storyFacts(small(), { demo: false, repeats: null }))).toBe('Every number on these cards comes from this history. Most were counted in this page, from the same points you see. None of them is typed in.');
    expect(last(storyFacts(small(), { demo: true, repeats: [] }))).toContain('The repeats were read from what the repeat finder saved.');
  });
});
