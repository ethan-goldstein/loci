import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FOLLOWS, LOOSE, PROVEN, SHARED, UNSORTED, labelExchanges, labelSession } from '../../src/sort/label.ts';
import type { ChunkTime, Evidence, Weight } from '../../src/sort/label.ts';
import { NO_RULES, RULES_FILE, loadRules, parseRules, projectOfFile } from '../../src/sort/rules.ts';

const T0 = Date.UTC(2026, 0, 5, 9, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

/**
 * A session written as a list of exchanges. Each has a prompt at `at` minutes, a reply one minute
 * later, and tool calls two minutes later. `stored: false` is a prompt too short to be kept.
 */
interface Turn {
  at: number;
  work?: [key: string, how: Weight][];
  stored?: boolean;
}

function session(turns: Turn[]) {
  const chunks: ChunkTime[] = [];
  const prompts: number[] = [];
  const events: Evidence[] = [];
  let id = 0;
  for (const turn of turns) {
    const t = T0 + turn.at * MIN;
    prompts.push(t);
    if (turn.stored !== false) chunks.push({ id: ++id, ts: t, human: true }, { id: ++id, ts: t + MIN, human: false });
    if (turn.work) events.push({ ts: t + 2 * MIN, at: turn.work.map(([key, how]) => ({ key, how })) });
  }
  return { chunks, prompts, events };
}

/** The label of each stored exchange, in order: "key placed". */
function labels(turns: Turn[], home: string | null = null): string[] {
  const s = session(turns);
  const out = labelSession(s.chunks, s.prompts, s.events, home);
  const names = ['unsorted', 'proven', 'shared', 'follows'];
  return out.filter((_, i) => i % 2 === 0).map((l) => `${l.key ?? '-'} ${names[l.placed]}`);
}

describe('labelSession', () => {
  it('calls an exchange proven when its tool calls point to one project', () => {
    expect(labels([{ at: 0, work: [['atlas', 'w']] }])).toEqual(['atlas proven']);
    // A read elsewhere does not change who did the work: 5 of 6 is over the bar.
    expect(labels([{ at: 0, work: [['atlas', 'w'], ['birch', 'r']] }])).toEqual(['atlas proven']);
  });

  it('calls it shared when several were touched, and files it under the one with most of the work', () => {
    expect(labels([{ at: 0, work: [['atlas', 'w'], ['birch', 'b'], ['cedar', 'b']] }])).toEqual(['atlas shared']);
  });

  it('never breaks a tie by picking one', () => {
    expect(labels([{ at: 0, work: [['atlas', 'b'], ['birch', 'b']] }])).toEqual(['- unsorted']);
    // The work right next to it settles it, when that leaves exactly one of the tied projects.
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 10, work: [['atlas', 'b'], ['birch', 'b']] }])).toEqual(['atlas proven', 'atlas shared']);
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 10, work: [['atlas', 'b'], ['birch', 'b']] }, { at: 20, work: [['birch', 'w']] }])).toEqual(['atlas proven', '- unsorted', 'birch proven']);
  });

  it('lets talk follow the work on both sides of it, when they agree', () => {
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 10 }, { at: 20 }, { at: 30, work: [['atlas', 'r']] }])).toEqual(['atlas proven', 'atlas follows', 'atlas follows', 'atlas proven']);
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 10 }, { at: 20, work: [['birch', 'w']] }])).toEqual(['atlas proven', '- unsorted', 'birch proven']);
  });

  it('wants one of the two sides to be within twelve hours', () => {
    const between = (at: number) => labels([{ at: 0, work: [['atlas', 'w']] }, { at }, { at: 30 * 60, work: [['atlas', 'w']] }])[1];
    expect(between(11 * 60)).toBe('atlas follows');
    expect(between(15 * 60)).toBe('- unsorted');
    expect(between(20 * 60)).toBe('atlas follows'); // ten hours before the work after it
  });

  it('at the ends of a session, follows only within the same sitting', () => {
    // After the last work: each prompt comes within the hour, until a long break.
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 10 }, { at: 60 }, { at: 115 }, { at: 300 }, { at: 305 }])).toEqual(['atlas proven', 'atlas follows', 'atlas follows', 'atlas follows', '- unsorted', '- unsorted']);
    // Before the first work.
    expect(labels([{ at: 0 }, { at: 20, work: [['atlas', 'w']] }])).toEqual(['atlas follows', 'atlas proven']);
    expect(labels([{ at: 0 }, { at: 5 }, { at: 200, work: [['atlas', 'w']] }])).toEqual(['- unsorted', '- unsorted', 'atlas proven']);
  });

  it('gives a whole session to the project it was started in, when all of its work was there', () => {
    const turns: Turn[] = [{ at: 0 }, { at: 200, work: [['atlas', 'w']] }, { at: 900 }, { at: 2000, work: [['atlas', 'b']] }, { at: 5000 }];
    expect(labels(turns, 'atlas')).toEqual(['atlas follows', 'atlas proven', 'atlas follows', 'atlas proven', 'atlas follows']);
    // Started somewhere else, the same session gets only what the work next to it proves.
    expect(labels(turns, 'birch')).toEqual(['- unsorted', 'atlas proven', 'atlas follows', 'atlas proven', '- unsorted']);
    // One piece of work on another project and the session is no longer about one thing.
    expect(labels([...turns, { at: 5010, work: [['cedar', 'w']] }], 'atlas').slice(-2)).toEqual(['- unsorted', 'cedar proven']);
  });

  it('leaves work on loose files, and the talk around it, unsorted', () => {
    expect(labels([{ at: 0, work: [[LOOSE, 'r']] }, { at: 5 }])).toEqual(['- unsorted', '- unsorted']);
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 5 }, { at: 10, work: [[LOOSE, 'w']] }])).toEqual(['atlas proven', '- unsorted', '- unsorted']);
    // A project still wins an exchange that also read a loose file.
    expect(labels([{ at: 0, work: [['atlas', 'w'], [LOOSE, 'r']] }])).toEqual(['atlas proven']);
  });

  it('cuts exchanges at prompts too short to be stored', () => {
    // "go on" was typed at minute 5 and is not in the store; the work after it is its own exchange.
    expect(labels([{ at: 0, work: [['atlas', 'w']] }, { at: 5, stored: false, work: [['birch', 'w']] }, { at: 10 }])).toEqual(['atlas proven', 'birch follows']);
  });

  it('keeps tool calls from before the first stored prompt out of it', () => {
    // A resumed session carries the old session's tool calls: they are a day older than its first prompt.
    const s = session([{ at: 0 }, { at: 5, work: [['atlas', 'w']] }]);
    s.events.unshift({ ts: T0 - 24 * HOUR, at: [{ key: 'birch', how: 'w' }] });
    const out = labelExchanges(s.chunks, s.prompts, s.events);
    expect(out.chunks.map((c) => `${c.key ?? '-'} ${c.placed}`)).toEqual([`- ${UNSORTED}`, `- ${UNSORTED}`, `atlas ${PROVEN}`, `atlas ${PROVEN}`]);
    expect(out.exchanges.map((x) => [x.chunks, x.key, x.score])).toEqual([
      [0, 'birch', [['birch', 5]]],
      [2, null, []],
      [2, 'atlas', [['atlas', 5]]],
    ]);
  });

  it('is empty for an empty session and exports the numbers the store holds', () => {
    expect(labelSession([], [], [])).toEqual([]);
    expect([UNSORTED, PROVEN, SHARED, FOLLOWS]).toEqual([0, 1, 2, 3]);
  });
});

describe('rules file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loci-rules-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = os.homedir();

  it('reads every kind of rule and expands the home folder', () => {
    const rules = parseRules({
      roots: ['~/code/'],
      same: { '~/code/atlas-old': '~/code/atlas' },
      names: { '~/code/atlas': '  Atlas maps  ' },
      files: [{ contains: ['Invoice', 'receipt'], project: '~/code/ledger' }],
      ignore: ['~/sdk'],
    });
    expect(rules.roots).toEqual([path.join(home, 'code')]);
    expect(rules.same.get(path.join(home, 'code/atlas-old'))).toBe(path.join(home, 'code/atlas'));
    expect(rules.names.get(path.join(home, 'code/atlas'))).toBe('Atlas maps');
    expect(rules.ignore.has(path.join(home, 'sdk'))).toBe(true);
    expect(projectOfFile('March INVOICE (2).pdf', rules)).toBe(path.join(home, 'code/ledger'));
    expect(projectOfFile('notes.txt', rules)).toBeNull();
    expect(parseRules({})).toEqual(NO_RULES);
  });

  it('refuses what it does not understand, naming the problem', () => {
    expect(() => parseRules([])).toThrow(/one object/);
    expect(() => parseRules({ project: {} })).toThrow(/unknown key "project"/);
    expect(() => parseRules({ roots: ['code'] })).toThrow(/full path or start with ~/);
    expect(() => parseRules({ same: { '~/a': '~/b', '~/b': '~/c' } })).toThrow(/points to a folder that itself points elsewhere/);
    expect(() => parseRules({ files: [{ contains: [], project: '~/x' }] })).toThrow(/at least one word/);
    expect(() => parseRules({ files: ['invoice'] })).toThrow(/"contains" and "project"/);
    expect(() => parseRules({ names: { '~/a': '' } })).toThrow(/non-empty string/);
  });

  it('loads the file from the store folder, or no rules when there is none', () => {
    expect(loadRules(tmp)).toBe(NO_RULES);
    fs.writeFileSync(path.join(tmp, RULES_FILE), JSON.stringify({ ignore: ['~/sdk'] }));
    expect(loadRules(tmp).ignore.size).toBe(1);
    fs.writeFileSync(path.join(tmp, RULES_FILE), '{ not json');
    expect(() => loadRules(tmp)).toThrow(/not valid JSON/);
  });
});
