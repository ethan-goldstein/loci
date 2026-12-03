import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ARRANGE } from '../../web/arrange.ts';
import { COLOR_MODES } from '../../web/palette.ts';
import { CARDS, FIGURES, NO_REQUEST, RESULTS_URL, fitRequest, formatHash, parseHash } from '../../web/tour-logic.ts';
import type { TourFacts, ViewState } from '../../web/tour-logic.ts';

describe('what the address bar can ask for', () => {
  it('opens the tour, optionally at a step', () => {
    expect(parseHash('#tour', 8)).toEqual({ ...NO_REQUEST, tour: 0 });
    expect(parseHash('#tour=3', 8)).toEqual({ ...NO_REQUEST, tour: 3 });
    expect(parseHash('tour=3', 8).tour).toBe(3);
    // Out of range or not a number: clamp or start at the beginning, never throw.
    expect(parseHash('#tour=99', 8).tour).toBe(7);
    expect(parseHash('#tour=abc', 8).tour).toBe(0);
    expect(parseHash('#tour=-2', 8).tour).toBe(0);
  });

  it('opens the story, optionally at a step, counted against its own deck', () => {
    expect(parseHash('#story', 8, 9)).toEqual({ ...NO_REQUEST, story: 0 });
    expect(parseHash('#story=4', 8, 9)).toEqual({ ...NO_REQUEST, story: 4 });
    expect(parseHash('#story=8', 8, 9).story).toBe(8);
    // The story has its own number of cards: one more than the tour here, and fewer there.
    expect(parseHash('#story=99', 8, 9).story).toBe(8);
    expect(parseHash('#story=99', 8, 3).story).toBe(2);
    expect(parseHash('#tour=99', 8, 3).tour).toBe(7);
    expect(parseHash('#story=abc', 8, 9).story).toBe(0);
    expect(parseHash('#story=-2', 8, 9).story).toBe(0);
    // Asking for one deck does not ask for the other, and the rest of a link is still read.
    expect(parseHash('#story=2', 8, 9).tour).toBeNull();
    expect(parseHash('#tour=2', 8, 9).story).toBeNull();
    expect(parseHash('#story=2&color=time', 8, 9)).toEqual({ ...NO_REQUEST, story: 2, color: 'time' });
  });

  it('runs a search, decoded and bounded', () => {
    expect(parseHash('#q=satellite%20orbit', 8)).toEqual({ ...NO_REQUEST, query: 'satellite orbit' });
    expect(parseHash('#q=satellite+orbit', 8).query).toBe('satellite orbit');
    expect(parseHash(`#q=${'a'.repeat(900)}`, 8).query).toHaveLength(512);
    expect(parseHash('#q=', 8).query).toBeNull();
    expect(parseHash('#q=%E0%A4%A', 8).query).toBeNull(); // a broken escape is not a query
  });

  it('ignores anything else', () => {
    expect(NO_REQUEST).toEqual({ tour: null, story: null, query: null, view: null, color: null, project: null, reveal: null, particle: null, chunks: null });
    expect(parseHash('', 8)).toEqual(NO_REQUEST);
    expect(parseHash('#', 8)).toEqual(NO_REQUEST);
    expect(parseHash('#section-2', 8)).toEqual(NO_REQUEST);
    expect(parseHash('#x=1&tour=2&q=hello', 8)).toEqual({ ...NO_REQUEST, tour: 2, query: 'hello' });
  });

  it('opens in an arrangement, but only one from the fixed list', () => {
    expect(parseHash('#view=timeline', 8)).toEqual({ ...NO_REQUEST, view: 'timeline' });
    expect(parseHash('#view=map', 8).view).toBe('map');
    expect(parseHash('#view=timeline&q=orbit', 8)).toEqual({ ...NO_REQUEST, query: 'orbit', view: 'timeline' });
    for (const name of ARRANGE) expect(parseHash(`#view=${name}`, 8).view).toBe(name);
    // Not a name the viewer knows, wrong case, or something that is not a name at all.
    expect(parseHash('#view=galaxy', 8).view).toBeNull();
    expect(parseHash('#view=Timeline', 8).view).toBeNull();
    expect(parseHash('#view=', 8).view).toBeNull();
    expect(parseHash('#view=__proto__', 8).view).toBeNull();
    expect(parseHash('#view=%3Cscript%3E', 8).view).toBeNull();
  });

  it('reads the parts of a link to a view: names from fixed lists, and numbers', () => {
    expect(parseHash('#view=clock&color=time&project=2&t=640&p=1234&n=6000', 8)).toEqual({ ...NO_REQUEST, view: 'clock', color: 'time', project: 2, reveal: 0.64, particle: 1234, chunks: 6000 });
    for (const mode of COLOR_MODES) expect(parseHash(`#color=${mode}`, 8).color).toBe(mode);
    expect(parseHash('#t=0', 8).reveal).toBe(0);
    expect(parseHash('#t=1000', 8).reveal).toBe(1);
    expect(parseHash('#t=99999', 8).reveal).toBe(1); // past the end is the end
    // Anything that is not a plain whole number is not a number: no signs, fractions, exponents, hex or spaces.
    for (const bad of ['-1', '1.5', '1e3', '0x10', '', ' 7', '7 ', 'NaN', 'Infinity', '12345678901', '%31', '__proto__']) {
      expect(parseHash(`#project=${bad}`, 8).project).toBeNull();
      expect(parseHash(`#p=${bad}`, 8).particle).toBeNull();
      expect(parseHash(`#n=${bad}`, 8).chunks).toBeNull();
      expect(parseHash(`#t=${bad}`, 8).reveal).toBeNull();
    }
    for (const bad of ['Time', 'rainbow', '', 'constructor', '%3Cb%3E']) expect(parseHash(`#color=${bad}`, 8).color).toBeNull();
  });
});

describe('a link to a view', () => {
  const state: ViewState = { view: 'timeline', color: 'time', project: 2, reveal: 0.64, particle: 1234, chunks: 6000 };

  it('reads back as what was written', () => {
    const states: ViewState[] = [
      state,
      { view: 'map', color: 'project', project: null, reveal: 1, particle: null, chunks: 6000 },
      { view: 'around', color: 'speaker', project: null, reveal: 0, particle: 0, chunks: 1 },
      { view: 'echoes', color: 'project', project: 0, reveal: 0.001, particle: null, chunks: 7692 },
    ];
    for (const s of states) {
      const back = parseHash(formatHash(s), 8);
      expect(back.view).toBe(s.view);
      expect(back.color).toBe(s.color);
      expect(back.project).toBe(s.project);
      expect(back.particle).toBe(s.particle);
      expect(back.reveal ?? 1).toBeCloseTo(s.reveal, 3);
      expect(back.tour).toBeNull();
      expect(back.query).toBeNull();
    }
    for (const name of ARRANGE) for (const mode of COLOR_MODES) expect(parseHash(formatHash({ ...state, view: name, color: mode }), 8)).toMatchObject({ view: name, color: mode });
  });

  it('always says the view and the colours, and the rest only where it is not the usual', () => {
    expect(formatHash({ view: 'map', color: 'project', project: null, reveal: 1, particle: null, chunks: 6000 })).toBe('#view=map&color=project');
    expect(formatHash(state)).toBe('#view=timeline&color=time&project=2&t=640&p=1234&n=6000');
    // The count of chunks is there to check a project or a chunk against, so it goes with them only.
    expect(formatHash({ ...state, project: null, particle: null })).toBe('#view=timeline&color=time&t=640');
    expect(formatHash({ ...state, particle: null, reveal: 1 })).toBe('#view=timeline&color=time&project=2&n=6000');
    // A slider position off its ends is an end.
    expect(formatHash({ ...state, project: null, particle: null, reveal: -3 })).toBe('#view=timeline&color=time&t=0');
    expect(formatHash({ ...state, project: null, particle: null, reveal: 7 })).toBe('#view=timeline&color=time');
  });

  it('is made of fixed names and digits and nothing else', () => {
    for (const name of ARRANGE) for (const mode of COLOR_MODES) expect(formatHash({ ...state, view: name, color: mode })).toMatch(/^#[a-z]+=[a-z]+(&[a-z]+=[a-z0-9]+)*$/);
  });

  it('keeps a project and a chunk only for the history they were counted in', () => {
    const asked = parseHash(formatHash(state), 8);
    // The same history: everything stands.
    expect(fitRequest(asked, 6000, 6)).toEqual(asked);
    // Another history, or this one after it grew: the view, colours and time stand, the numbers go.
    expect(fitRequest(asked, 6001, 6)).toEqual({ ...asked, project: null, particle: null });
    // The same count but fewer projects than the link's, or a chunk past the end: that one goes.
    expect(fitRequest(asked, 6000, 2)).toEqual({ ...asked, project: null });
    expect(fitRequest({ ...asked, chunks: null }, 1000, 6)).toEqual({ ...asked, chunks: null, particle: null });
    // Typed by hand without a count: taken at its word where it is in range.
    expect(fitRequest(parseHash('#project=1&p=5', 8), 10, 3)).toMatchObject({ project: 1, particle: 5 });
  });

  it('opens "around" only when it still has a chunk to be around', () => {
    const around = parseHash(formatHash({ ...state, view: 'around', project: null }), 8);
    expect(fitRequest(around, 6000, 6).view).toBe('around');
    expect(fitRequest(around, 5999, 6)).toMatchObject({ view: 'map', particle: null });
    expect(fitRequest(parseHash('#view=around', 8), 6000, 6).view).toBe('map');
    // Every other view needs nothing.
    expect(fitRequest(parseHash('#view=strata', 8), 5999, 6).view).toBe('strata');
  });
});

describe('the cards', () => {
  const facts: TourFacts = {
    n: 6000,
    knn: 8,
    layers: [365, 28, 3],
    demo: true,
    query: 'sourdough starter hydration',
    hops: 2,
    compared: 318,
    both: 5,
    meaning: 7,
    keywords: 7,
    folded: 4,
    repeat: { text: 'Keep the answer short.', sessions: 46 },
  };

  it('say something on every card, from the numbers they are given', () => {
    expect(CARDS).toHaveLength(8);
    const all = CARDS.map((c) => c.body(facts).join(' '));
    for (const text of all) {
      expect(text.length).toBeGreaterThan(60);
      expect(text).not.toMatch(/undefined|NaN/);
      expect(text).not.toContain('—'); // no em dashes
    }
    expect(all[0]).toContain('6,000 messages from an invented history');
    expect(all[2]).toContain('365 of the 6,000');
    expect(all[2]).toContain('3 at the very top');
    expect(all[3]).toContain('"sourdough starter hydration"');
    expect(all[3]).toContain('2 long hops');
    expect(all[4]).toContain('compared 318 messages');
    expect(all[5]).toContain('5 were found by both, 7 by meaning only and 7 by keywords only');
    expect(all[6]).toContain('46 separate sessions');
  });

  it('read naturally at the edges', () => {
    const body = (i: number, f: Partial<TourFacts>) => CARDS[i]!.body({ ...facts, ...f }).join(' ');
    expect(body(0, { demo: false })).toContain('from your history');
    expect(body(3, { hops: 1 })).toContain('1 long hop,');
    expect(body(2, { layers: [40] })).not.toContain('third');
    expect(body(5, { both: 1, folded: 0 })).toContain('1 was found by both');
    expect(body(5, { folded: 0 })).not.toContain('here)');
    expect(body(6, { repeat: null })).toContain('Nothing has been said in enough separate sessions');
    // Before a search has run, the card still reads as a sentence.
    expect(body(4, { compared: undefined })).toContain('compared 0 messages');
  });

  it('quote only results that are in the published results file', () => {
    const results = fs.readFileSync(new URL('../../RESULTS.md', import.meta.url), 'utf8');
    for (const [name, figure] of Object.entries(FIGURES)) expect(results, `${name}: ${figure}`).toContain(figure);
    // The habits figure is the count of repeated things, not a stray 79 elsewhere.
    expect(results).toContain(`${FIGURES.habits} things were said in 3 or more sessions`);
    expect(RESULTS_URL).toMatch(/^https:\/\/github\.com\/ethan-goldstein\/loci\//);
    const last = CARDS[CARDS.length - 1]!.body(facts).join(' ');
    expect(last).toContain('98.1%');
    expect(last).toContain('6.38 times faster');
    expect(last).toContain('0.368 against 0.496');
  });
});
