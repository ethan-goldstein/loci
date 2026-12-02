import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paths } from '../../src/config.ts';
import { Engine } from '../../src/engine.ts';
import { ingest } from '../../src/ingest/run.ts';
import { Store } from '../../src/ingest/store.ts';
import { DEMO_MODEL, buildDemoStore, hashEmbedder } from '../../src/prove/demo.ts';
import { buildViewerData } from '../../src/serve/export.ts';
import { AS_STARTED, FOLLOWS, PROVEN, UNSORTED, UNSORTED_KEY } from '../../src/sort/label.ts';
import { NO_RULES, parseRules } from '../../src/sort/rules.ts';
import { applySort, planSort, sessionLines, sortSummary, traceLines } from '../../src/sort/run.ts';
import { HOME, fakeDisk } from './sort-disk.ts';

// Every session, folder, file and repository below is invented for the test.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loci-sort-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const CODE = `${HOME}/code`;
const DAY = 24 * 60;
const T0 = Date.UTC(2026, 1, 2, 10, 0, 0);
let lineNo = 0;

/** One transcript, written the way the assistant writes them. `min` is minutes after the start. */
function transcript(sessionId: string, cwd: string, startMin: number) {
  const lines: string[] = [];
  const line = (min: number, o: Record<string, unknown>) =>
    lines.push(JSON.stringify({ uuid: `u-${++lineNo}`, sessionId, timestamp: new Date(T0 + (startMin + min) * 60_000).toISOString(), entrypoint: 'claude-desktop', cwd, isSidechain: false, ...o }));
  const t = {
    human: (min: number, text: string) => (line(min, { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } }), t),
    says: (min: number, text: string) => (line(min, { type: 'assistant', message: { role: 'assistant', model: 'test-model', content: [{ type: 'text', text }] } }), t),
    tool: (min: number, name: string, input: Record<string, unknown>) =>
      (line(min, { type: 'assistant', message: { role: 'assistant', model: 'test-model', content: [{ type: 'tool_use', id: `call-${lineNo}`, name, input }] } }), t),
    write(source: string) {
      const dir = path.join(source, cwd.replaceAll('/', '-'));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${sessionId}.jsonl`);
      fs.writeFileSync(file, lines.join('\n') + '\n');
      return file;
    },
  };
  return t;
}

const disk = fakeDisk({
  dirs: [`${CODE}/atlas/src`, `${CODE}/birch`, `${CODE}/cedar`, `${CODE}/dune`, `${CODE}/toolkit`, `${HOME}/Downloads/Ember Site`],
  repos: { [`${CODE}/dune`]: 'git@github.com:samdev/dune-app.git' },
});

describe('loci sort, from transcripts to the store', () => {
  const source = path.join(tmp, 'transcripts');
  const dbFile = path.join(tmp, 'store', 'loci.db');
  let store: Store;
  let goneFile = '';

  beforeAll(async () => {
    // Started in atlas, but the third request was for birch.
    transcript('aaaa1111-0000-4000-8000-000000000001', `${CODE}/atlas`, 0)
      .human(0, 'Please add a parser for the config file format')
      .tool(1, 'Write', { file_path: `${CODE}/atlas/src/parser.ts`, content: 'x' })
      .says(2, 'Added the parser and wired it into the loader, with a test for each token kind.')
      .human(3, 'What does the parser do with comments in the file?')
      .says(4, 'It skips them: a line that starts with a hash is dropped before anything is tokenised.')
      .human(5, 'Now fix the birch build script as well, please')
      .tool(6, 'Bash', { command: 'cd ~/code/birch && npm run build' })
      .says(7, 'The birch build passes again now that the output path points at the right folder.')
      .human(8, 'Remind me what a monad is, in two short lines')
      .says(9, 'A monad wraps a value together with a rule for chaining steps that produce wrapped values.')
      .write(source);
    // Started in birch: its own work, a project outside the work folder, a loose file, a renamed folder.
    transcript('bbbb2222-0000-4000-8000-000000000002', `${CODE}/birch`, DAY)
      .human(0, 'Tidy the release notes for the next version')
      .tool(1, 'Edit', { file_path: `${CODE}/birch/NOTES.md`, old_string: 'a', new_string: 'b' })
      .says(2, 'The notes are grouped by feature now, with the breaking change called out first.')
      .human(3, 'Put the landing page in my downloads site folder')
      .tool(4, 'Write', { file_path: `${HOME}/Downloads/Ember Site/index.html`, content: 'x' })
      .says(5, 'The landing page is written, with the headline and the three feature cards in place.')
      .human(6, 'Read the march invoice and total it for me please')
      .tool(7, 'Read', { file_path: `${HOME}/Downloads/invoice-march.pdf` })
      .says(8, 'The invoice comes to four line items, and the total matches the figure in the footer.')
      .human(9, 'Copy the old atlas helper into this project now')
      .tool(10, 'Read', { file_path: `${CODE}/atlas-old/helper.ts` })
      .says(11, 'The old helper depends on a module that no longer exists, so it needs a small rewrite.')
      .write(source);
    // Started in cedar: a repository named by address, then a tool install.
    transcript('cccc3333-0000-4000-8000-000000000003', `${CODE}/cedar`, 2 * DAY)
      .human(0, 'Which repository has the open pull requests now?')
      .tool(1, 'Bash', { command: 'gh pr list --repo samdev/dune-app' })
      .says(2, 'There are two open pull requests, and both are waiting on the same failing check.')
      .human(3, 'Run the installer from the toolkit folder please')
      .tool(4, 'Bash', { command: 'cd ~/code/toolkit && ./install.sh' })
      .says(5, 'The installer finished and put the command on the path for new shells.')
      .write(source);
    transcript('dddd4444-0000-4000-8000-000000000004', `${CODE}/cedar`, 3 * DAY)
      .human(0, 'Add a changelog to cedar for the new release')
      .tool(1, 'Write', { file_path: `${CODE}/cedar/CHANGELOG.md`, content: 'x' })
      .says(2, 'The changelog lists the three changes since the last tag, newest first.')
      .write(source);
    // No tool call at all: nothing proves a project.
    transcript('eeee5555-0000-4000-8000-000000000005', `${CODE}/atlas`, 4 * DAY)
      .human(0, 'Explain what a mutex is and when to use one')
      .says(1, 'A mutex lets one thread at a time into a section of code that touches shared state.')
      .write(source);
    // Stored, and then its transcript is deleted before the sort.
    goneFile = transcript('ffff6666-0000-4000-8000-000000000006', `${CODE}/cedar`, 5 * DAY)
      .human(0, 'Rename the cedar config keys to snake case')
      .tool(1, 'Write', { file_path: `${CODE}/cedar/config.json`, content: 'x' })
      .says(2, 'Every key is snake case now, and the loader accepts the old names for one release.')
      .write(source);

    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    store = new Store(dbFile);
    await ingest(store, source, { liveWindowMs: 0 });
    fs.rmSync(goneFile);
  });
  afterAll(() => store.close());

  const sorted = (rules = NO_RULES, trace?: string) => planSort(store, { source, rules, home: HOME, disk, trace });
  const byName = (plan: Awaited<ReturnType<typeof sorted>>) => Object.fromEntries(plan.report.byProject.map((p) => [p.name, [p.chunks, p.proven, p.sessions]]));

  it('files each exchange under the project its tool calls worked in', async () => {
    const plan = await sorted();
    expect(plan.report).toMatchObject({ chunks: 26, sessions: 6, sessionsRead: 5, roots: 1, projects: 7, moved: 12 });
    expect(plan.report.placed).toEqual({ proven: 16, shared: 0, follows: 2, unsorted: 6, asStarted: 2 });
    expect(byName(plan)).toEqual({
      birch: [6, 4, 2], // its own notes, plus the build fix asked for in the atlas session and the talk after it
      cedar: [4, 2, 2], // the changelog, plus the session with no transcript left
      atlas: [2, 2, 1],
      'atlas-old': [2, 2, 1],
      dune: [2, 2, 1], // named only by its repository address
      toolkit: [2, 2, 1],
      'Ember Site': [2, 2, 1], // outside the work folder: a project because a session wrote into it
    });
    expect(plan.report.byProject[0]!.name).toBe('birch');
    expect(plan.projects[0]).toEqual({ key: UNSORTED_KEY, name: 'Unsorted' });
    // Keys are stored with the home folder written as ~, never as the real path.
    expect(plan.projects.map((p) => p.key).sort()).toEqual(['(unsorted)', '~/Downloads/Ember Site', '~/code/atlas', '~/code/atlas-old', '~/code/birch', '~/code/cedar', '~/code/dune', '~/code/toolkit']);
    expect(plan.loose).toEqual([{ name: 'invoice-march.pdf', calls: 1 }]);
  });

  it('says where each session went, and can show one exchange by exchange', async () => {
    const plan = await sorted(NO_RULES, 'aaaa1111');
    const atlas = plan.sessions.find((s) => s.id === 'aaaa1111')!;
    expect(atlas).toMatchObject({ day: '2026-02-02', startedIn: 'atlas', chunks: 8 });
    expect(atlas.parts).toEqual([
      { project: 'atlas', placed: 'proven', chunks: 2 },
      { project: 'birch', placed: 'follows', chunks: 2 },
      { project: 'birch', placed: 'proven', chunks: 2 },
      { project: 'Unsorted', placed: 'unsorted', chunks: 2 }, // between atlas work and birch work
    ]);
    expect(plan.trace!.map((x) => [x.at, x.chunks, x.project, x.placed, x.evidence])).toEqual([
      ['2026-02-02 10:00', 2, 'atlas', 'proven', [{ project: 'atlas', weight: 5 }]],
      ['2026-02-02 10:03', 2, null, 'unsorted', []],
      ['2026-02-02 10:05', 2, 'birch', 'proven', [{ project: 'birch', weight: 2 }]],
      ['2026-02-02 10:08', 2, 'birch', 'follows', []],
    ]);
    expect(plan.sessions.find((s) => s.id === 'ffff6666')!.parts).toEqual([{ project: 'cedar', placed: 'as started', chunks: 2 }]);
    expect(plan.sessions.find((s) => s.id === 'eeee5555')!.parts).toEqual([{ project: 'Unsorted', placed: 'unsorted', chunks: 2 }]);
    // The printed forms carry names and numbers only.
    const printed = [...sortSummary(plan.report), ...sessionLines(plan.sessions), ...traceLines(plan.trace!)].join('\n');
    expect(printed).toContain('26 chunks from 6 sessions (5 with a transcript still on disk), sorted into 7 projects.');
    expect(printed).toContain('2026-02-02 aaaa1111     8 chunks, started in atlas: atlas 2, birch 2 (follows), birch 2, Unsorted 2 (unsorted)');
    expect(printed).not.toMatch(/parser|monad|invoice comes/);
  });

  it('follows the private rules: same folder, loose files, ignored folders, names', async () => {
    const rules = parseRules({
      same: { [`${CODE}/atlas-old`]: `${CODE}/atlas` },
      files: [{ contains: ['invoice'], project: `${CODE}/ledger` }],
      ignore: [`${CODE}/toolkit`],
      names: { [`${CODE}/dune`]: 'Dune app' },
    });
    const plan = await sorted(rules);
    expect(byName(plan)).toEqual({
      birch: [6, 4, 2],
      atlas: [4, 4, 2], // the renamed folder's work is atlas's
      cedar: [4, 2, 2],
      'Dune app': [4, 2, 1], // the install in the ignored folder proves nothing, so that talk follows the work before it
      ledger: [2, 2, 1],
      'Ember Site': [2, 2, 1],
    });
    expect(plan.report.placed).toEqual({ proven: 16, shared: 0, follows: 4, unsorted: 4, asStarted: 2 });
    expect(plan.loose).toEqual([]);
  });

  it('saves the sort beside the first labels, and takes it away again', async () => {
    const before = store.allChunks().map((c) => c.projectId);
    const backup = `${dbFile}.before-sort`;
    store.backupTo(backup);
    expect(store.hasSort()).toBe(false);

    const plan = await sorted();
    applySort(store, plan);
    expect(store.hasSort()).toBe(true);
    expect(store.sortedProjects()[0]).toEqual({ id: 1, key: UNSORTED_KEY, name: 'Unsorted' });
    const rows = store.sortRows();
    expect(rows.length).toBe(26);
    const tally = new Map<number, number>();
    for (const r of rows) tally.set(r.placed, (tally.get(r.placed) ?? 0) + 1);
    expect([UNSORTED, PROVEN, FOLLOWS, AS_STARTED].map((p) => tally.get(p))).toEqual([6, 16, 2, 2]);
    // Sorting again replaces the labelling rather than adding to it.
    applySort(store, plan);
    expect(store.sortRows().length).toBe(26);
    // The first labels are untouched, which is what the measuring commands rely on.
    expect(store.allChunks().map((c) => c.projectId)).toEqual(before);

    expect(store.clearSort()).toBe(26);
    expect(store.hasSort()).toBe(false);
    expect(store.sortedProjects()).toEqual([]);
    expect(store.clearSort()).toBe(0);

    // The copy made before sorting is a whole store of its own.
    const copy = new Store(backup, { readOnly: true });
    expect(copy.allChunks().length).toBe(26);
    expect(copy.hasSort()).toBe(false);
    copy.close();
    expect(() => store.replaceSort([{ key: UNSORTED_KEY, name: 'Unsorted' }], [{ chunkId: 1, project: 3, placed: 1 }])).toThrow(/not in the list/);
    expect(store.hasSort()).toBe(false);
  });
});

describe('the engine and the viewer with sorted labels', () => {
  it('shows the sorted projects where asked, and the first labels everywhere else', async () => {
    const cfg = await buildDemoStore(path.join(tmp, 'demo'), 400, 5);
    const plain = Engine.open(cfg, { embedder: hashEmbedder(), save: true });
    const n = plain.n;
    const launch = Array.from(plain.project);
    const firstName = plain.projectName(launch[n - 1]!);
    // Asking for sorted labels on a store that was never sorted gives the first labels.
    const unsortedStore = Engine.open(cfg, { embedder: hashEmbedder(), save: false, labels: 'sorted' });
    expect([unsortedStore.labels, unsortedStore.placed, unsortedStore.unsortedId]).toEqual(['launch', null, null]);
    expect(buildViewerData(unsortedStore, { demo: true, model: DEMO_MODEL }).manifest).not.toHaveProperty('unsorted');
    unsortedStore.close();
    plain.close();

    // A sort written by hand: every fifth chunk unsorted, the rest split over two projects. The
    // last chunk has no row, as if it was stored after the sort.
    const want = (id: number) => (id % 5 === 0 ? { project: 0, placed: UNSORTED } : id % 2 === 1 ? { project: 1, placed: PROVEN } : { project: 2, placed: FOLLOWS });
    const store = new Store(paths(cfg).db);
    store.replaceSort(
      [{ key: UNSORTED_KEY, name: 'Unsorted' }, { key: '~/code/first', name: firstName }, { key: '~/code/zeta', name: 'zeta' }],
      Array.from({ length: n - 1 }, (_, i) => ({ chunkId: i + 1, ...want(i + 1) })),
    );
    store.close();

    const engine = Engine.open(cfg, { embedder: hashEmbedder(), save: false, labels: 'sorted' });
    expect(engine.labels).toBe('sorted');
    expect(engine.projects.map((p) => p.name)).toEqual(['Unsorted', firstName, 'zeta']);
    expect(engine.unsortedId).toBe(1);
    for (const id of [1, 2, 5, 10, 77, n - 1]) {
      expect(engine.project[id - 1]).toBe(want(id).project + 1);
      expect(engine.placed![id - 1]).toBe(want(id).placed);
    }
    // The chunk with no row joins the sorted project named like the folder it was started in.
    expect([engine.project[n - 1], engine.placed![n - 1]]).toEqual([2, AS_STARTED]);
    // A session is shown under the project most of its chunks were sorted into.
    for (const [pk, s] of engine.sessions) {
      const tally = new Map<number, number>();
      for (let i = 0; i < n; i++) if (engine.sessionPk[i] === pk) tally.set(engine.project[i]!, (tally.get(engine.project[i]!) ?? 0) + 1);
      expect(tally.get(s.projectId)).toBe(Math.max(...tally.values()));
    }

    // In the viewer the group that is no project goes last, whatever its size, and is flagged.
    const { manifest } = buildViewerData(engine, { demo: true, model: DEMO_MODEL });
    expect(manifest.projects.map((p) => p.name).at(-1)).toBe('Unsorted');
    expect(manifest.unsorted).toBe(manifest.projects.length - 1);
    expect(manifest.projects.slice(0, -1).map((p) => p.count)).toEqual([...manifest.projects.slice(0, -1).map((p) => p.count)].sort((a, b) => b - a));
    expect(manifest.projects.reduce((a, p) => a + p.count, 0)).toBe(n);
    engine.close();

    // The default, which the measuring commands use, still sees the first labels.
    const measured = Engine.open(cfg, { embedder: hashEmbedder(), save: false });
    expect([measured.labels, measured.placed, measured.unsortedId]).toEqual(['launch', null, null]);
    expect(Array.from(measured.project)).toEqual(launch);
    measured.close();
  });
});
