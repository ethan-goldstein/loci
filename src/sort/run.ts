import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact } from '../ingest/redact.ts';
import type { Store } from '../ingest/store.ts';
import { readEvidence } from './evidence.ts';
import type { RawSession } from './evidence.ts';
import { AS_STARTED, FOLLOWS, LOOSE, PLACED_NAMES, PROVEN, SHARED, UNSORTED, UNSORTED_KEY, labelExchanges } from './label.ts';
import type { Evidence, ExchangeLabel, Placed, Weight } from './label.ts';
import { findRoots, isMedia, launchFolder, placeOf, repoOf, reposUnder } from './place.ts';
import type { Disk, Layout } from './place.ts';
import { projectOfFile } from './rules.ts';
import type { Rules } from './rules.ts';

/**
 * `loci sort`: gives every stored chunk a second project label, worked out from the tool calls in
 * the raw transcripts. See place.ts for what counts as a project and label.ts for how an exchange
 * is labelled. Nothing here reads, prints or writes conversation text.
 */

export interface SortReport {
  chunks: number;
  sessions: number;
  /** Sessions whose transcript could still be read. The rest keep the label they were started with. */
  sessionsRead: number;
  /** Folders whose children were treated as projects. A count: the names stay private. */
  roots: number;
  projects: number;
  placed: { proven: number; shared: number; follows: number; unsorted: number; asStarted: number };
  /** Chunks placed in a project other than the folder their session was started in. */
  moved: number;
  byProject: { name: string; chunks: number; proven: number; sessions: number }[];
}

/** Where one session's chunks went: enough to check the sort by eye, with no text in it. */
export interface SessionSplit {
  /** The first characters of the session id, enough to find its transcript. */
  id: string;
  /** The day it began, as YYYY-MM-DD. */
  day: string;
  /** The project of the folder it was started in, or null when that is not a project. */
  startedIn: string | null;
  chunks: number;
  parts: { project: string; placed: string; chunks: number }[];
}

export interface SortPlan {
  projects: { key: string; name: string }[];
  rows: { chunkId: number; project: number; placed: Placed }[];
  report: SortReport;
  sessions: SessionSplit[];
  /**
   * Loose files no rule claims, with how many tool calls touched each, most touched first. They
   * are the candidates for a `files` rule. File names are private, so this never goes in `report`.
   */
  loose: { name: string; calls: number }[];
  /** The session asked for with `trace`, or null. */
  trace: TraceRow[] | null;
}

export interface SortOptions {
  /** Where the raw transcripts are. */
  source: string;
  rules: Rules;
  /** The person's home folder. Paths outside it are never project work. */
  home?: string;
  disk?: Disk;
  /** The start of a session id: that session comes back exchange by exchange in `plan.trace`. */
  trace?: string;
  onProgress?: (done: number, total: number) => void;
}

/** One exchange of the traced session. Folder names, times and counts; no text. */
export interface TraceRow {
  /** When it began, as an ISO time, or null when nothing dates it. */
  at: string | null;
  chunks: number;
  project: string | null;
  placed: string;
  /** What its own tool calls pointed to: folder name and weight, heaviest first. */
  evidence: { project: string; weight: number }[];
}

/** The disk as it is now. Listings are remembered for the length of one run. */
export function realDisk(): Disk {
  const listings = new Map<string, string[]>();
  const seen = new Map<string, boolean>();
  return {
    isDir(p) {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    exists(p) {
      let hit = seen.get(p);
      if (hit === undefined) seen.set(p, (hit = fs.existsSync(p)));
      return hit;
    },
    dirs(p) {
      let names = listings.get(p);
      if (!names) {
        try {
          names = fs
            .readdirSync(p, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
            .map((e) => e.name);
        } catch {
          names = [];
        }
        listings.set(p, names);
      }
      return names;
    },
    isRepo: (p) => fs.existsSync(path.join(p, '.git')),
    remote(p) {
      // Read from the folder's own settings file; no program is run.
      try {
        const file = path.join(p, '.git', 'config');
        if (fs.statSync(file).size > 200_000) return null;
        const section = /\[remote "origin"\]([^[]*)/.exec(fs.readFileSync(file, 'utf8'));
        return section ? (/^\s*url\s*=\s*(\S+)/m.exec(section[1]!)?.[1] ?? null) : null;
      } catch {
        return null;
      }
    },
  };
}

const STRONGER: Record<Weight, number> = { w: 4, b: 3, g: 2, r: 1 };
const STARTED = 'started:';

export async function planSort(store: Store, opts: SortOptions): Promise<SortPlan> {
  const home = opts.home ?? os.homedir();
  const disk = opts.disk ?? realDisk();
  const { rules } = opts;
  const sessions = store.sessions();
  const launchName = new Map(store.projects().map((p) => [p.id, p.name]));
  const raw = await readEvidence(opts.source, new Set(sessions.map((s) => s.sessionId)), home, disk, { onProgress: opts.onProgress });

  const roots = rules.roots ?? findRoots([...raw.values()].flatMap((r) => (r.launch ? [r.launch] : [])), home);
  const layout: Layout = { home, roots: [...roots].sort((a, b) => b.length - a.length || a.localeCompare(b)) };
  const same = (root: string) => rules.same.get(root) ?? root;

  // First pass: every folder the tool calls touched, and whether it counts as a project.
  const seen = new Map<string, { outside: boolean; inside: boolean; wrote: boolean }>();
  for (const r of raw.values()) {
    for (const e of r.events) {
      for (const ref of e.refs) {
        const place = placeOf(ref.path, layout, disk);
        if (place?.kind !== 'project') continue;
        const s = seen.get(place.root) ?? { outside: place.outside, inside: false, wrote: false };
        if (place.inside) s.inside = true;
        if (ref.how === 'w') s.wrote = true;
        seen.set(place.root, s);
      }
    }
  }
  const known = new Set<string>();
  const repoIndex = new Map<string, string>();
  for (const [root, s] of [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (rules.ignore.has(root)) continue;
    const { isRepo, repos } = reposUnder(root, s.outside, disk);
    // In a work root: a folder that exists, or one that is gone but had files touched inside it.
    // Elsewhere: a git repository, or a folder a stored session wrote files into.
    const counts = s.outside ? isRepo || s.wrote : disk.isDir(root) || s.inside;
    if (!counts) continue;
    known.add(root);
    for (const repo of repos) if (!repoIndex.has(repo)) repoIndex.set(repo, root);
  }
  // A project you named in the rules file is known whether or not anything else points to it.
  for (const rule of rules.files) known.add(rule.project);
  for (const to of rules.same.values()) known.add(to);
  // A repository address can also point at a project no tool call touched directly.
  for (const root of roots) {
    for (const name of disk.dirs(root)) {
      const dir = path.join(root, name);
      if (rules.ignore.has(dir)) continue;
      const repo = repoOf(disk.remote(dir));
      if (repo && !repoIndex.has(repo)) {
        repoIndex.set(repo, dir);
        known.add(dir);
      }
    }
  }

  const launchKey = (r: RawSession): string | null => {
    if (!r.launch) return null;
    const place = placeOf(launchFolder(r.launch), layout, disk);
    return place?.kind === 'project' ? same(place.root) : null;
  };

  // Second pass: label each session's chunks.
  const keyOf = new Map<number, string | null>();
  const placedOf = new Map<number, Placed>();
  const startedIn = new Map<number, string | null>();
  const looseCalls = new Map<string, number>();
  let traced: ExchangeLabel[] | null = null;
  let sessionsRead = 0;
  for (const s of sessions) {
    const chunks = store.chunkTimes(s.pk);
    if (chunks.length === 0) continue;
    const r = raw.get(s.sessionId);
    if (!r) {
      // No transcript left to read: keep the label the session was started with.
      const key = `${STARTED}${launchName.get(s.projectId) ?? 'unknown'}`;
      for (const c of chunks) {
        keyOf.set(c.id, key);
        placedOf.set(c.id, AS_STARTED);
        startedIn.set(c.id, key);
      }
      continue;
    }
    sessionsRead++;
    const launch = launchKey(r);
    const events: Evidence[] = [];
    for (const e of r.events) {
      const at = new Map<string, Weight>();
      const add = (key: string, how: Weight) => {
        const had = at.get(key);
        if (had === undefined || STRONGER[how] > STRONGER[had]) at.set(key, how);
      };
      for (const ref of e.refs) {
        const place = placeOf(ref.path, layout, disk);
        if (!place) continue;
        if (place.kind === 'file') {
          if (ref.how === 'c' || rules.ignore.has(path.join(place.dir, place.name))) continue;
          const owner = projectOfFile(place.name, rules);
          if (owner) add(same(owner), ref.how);
          else if (!isMedia(place.name)) {
            add(LOOSE, ref.how);
            looseCalls.set(place.name, (looseCalls.get(place.name) ?? 0) + 1);
          }
          continue;
        }
        if (!known.has(place.root)) continue;
        const key = same(place.root);
        // Every command of a session runs in the folder it was started in unless it moves, so
        // merely running there, or naming that folder without touching anything in it, says
        // nothing. Running in a folder the session had to move to is work there.
        if (key === launch && (ref.how === 'c' || (ref.how !== 'w' && !place.inside))) continue;
        add(key, ref.how === 'c' ? 'b' : ref.how);
      }
      for (const repo of e.repos) {
        const root = repoIndex.get(repo);
        if (root && known.has(root)) add(same(root), 'g');
      }
      if (at.size > 0) events.push({ ts: e.ts, at: [...at.entries()].map(([key, how]) => ({ key, how })) });
    }
    const { chunks: labelled, exchanges } = labelExchanges(
      chunks.map((c) => ({ id: c.id, ts: c.ts, human: c.role === 'human' })),
      r.prompts,
      events,
      launch !== null && known.has(launch) ? launch : null,
    );
    if (opts.trace && traced === null && s.sessionId.startsWith(opts.trace)) traced = exchanges;
    for (const l of labelled) {
      keyOf.set(l.id, l.key);
      placedOf.set(l.id, l.placed);
      startedIn.set(l.id, launch);
    }
  }

  // Names. A project is shown by its folder name unless the rules file gives another.
  const counts = new Map<string, number>();
  for (const key of keyOf.values()) if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  const baseName = (key: string) => (key.startsWith(STARTED) ? key.slice(STARTED.length) : (rules.names.get(key) ?? path.basename(key)));
  // A session with no transcript joins the sorted project of the same name, when there is exactly one.
  const byBase = new Map<string, string[]>();
  for (const key of counts.keys()) if (!key.startsWith(STARTED)) byBase.set(baseName(key), [...(byBase.get(baseName(key)) ?? []), key]);
  const merged = (key: string | null): string | null => {
    if (key === null || !key.startsWith(STARTED)) return key;
    const twins = byBase.get(baseName(key)) ?? [];
    return twins.length === 1 ? twins[0]! : key;
  };
  const finalCounts = new Map<string, number>();
  for (const [key, n] of counts) finalCounts.set(merged(key)!, (finalCounts.get(merged(key)!) ?? 0) + n);
  const ordered = [...finalCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key);
  const taken = new Map<string, number>();
  for (const key of ordered) taken.set(baseName(key), (taken.get(baseName(key)) ?? 0) + 1);
  const tilde = (p: string) => (p === home ? '~' : p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);
  const shown = (key: string) => {
    const base = baseName(key);
    // Two projects with the same folder name are told apart by the folder they sit in.
    const name = (taken.get(base) ?? 0) > 1 && !key.startsWith(STARTED) ? `${base} (${path.basename(path.dirname(key))})` : base;
    return redact(name).text;
  };
  const projects = [{ key: UNSORTED_KEY, name: 'Unsorted' }, ...ordered.map((key) => ({ key: redact(tilde(key)).text, name: shown(key) }))];
  const indexOf = new Map(ordered.map((key, i) => [key, i + 1]));

  const rows: SortPlan['rows'] = [];
  const placed = { proven: 0, shared: 0, follows: 0, unsorted: 0, asStarted: 0 };
  const perProject = ordered.map(() => ({ chunks: 0, proven: 0, sessions: new Set<number>() }));
  const splits: SessionSplit[] = [];
  let moved = 0;
  for (const s of sessions) {
    const times = store.chunkTimes(s.pk);
    if (times.length === 0) continue;
    const parts = new Map<string, number>();
    const started = startedIn.get(times[0]!.id) ?? null;
    splits.push({ id: s.sessionId.slice(0, 8), day: new Date(times[0]!.ts).toISOString().slice(0, 10), startedIn: started === null ? null : shown(merged(started)!), chunks: times.length, parts: [] });
    for (const c of times) {
      const key = merged(keyOf.get(c.id) ?? null);
      const how = key === null ? UNSORTED : (placedOf.get(c.id) ?? UNSORTED);
      const project = key === null ? 0 : indexOf.get(key)!;
      rows.push({ chunkId: c.id, project, placed: how });
      const part = `${projects[project]!.name}\u0000${PLACED_NAMES[how]}`;
      parts.set(part, (parts.get(part) ?? 0) + 1);
      if (how === PROVEN) placed.proven++;
      else if (how === SHARED) placed.shared++;
      else if (how === FOLLOWS) placed.follows++;
      else if (how === AS_STARTED) placed.asStarted++;
      else placed.unsorted++;
      if (project > 0) {
        const p = perProject[project - 1]!;
        p.chunks++;
        if (how === PROVEN) p.proven++;
        p.sessions.add(s.pk);
        if (how !== AS_STARTED && key !== startedIn.get(c.id)) moved++;
      }
    }
    splits[splits.length - 1]!.parts = [...parts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([part, chunks]) => ({ project: part.split('\u0000')[0]!, placed: part.split('\u0000')[1]!, chunks }));
  }
  rows.sort((a, b) => a.chunkId - b.chunkId);
  splits.sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));

  const folderName = (key: string) => (key === LOOSE ? '(loose files)' : indexOf.has(merged(key)!) ? shown(merged(key)!) : redact(path.basename(key)).text);
  const trace: TraceRow[] | null =
    traced &&
    (traced as ExchangeLabel[])
      .filter((x) => x.chunks > 0 || x.score.length > 0)
      .map((x) => ({
        at: Number.isFinite(x.t) ? new Date(x.t).toISOString().slice(0, 16).replace('T', ' ') : null,
        chunks: x.chunks,
        project: x.key === null ? null : folderName(x.key),
        placed: PLACED_NAMES[x.placed],
        evidence: x.score.map(([key, weight]) => ({ project: folderName(key), weight })),
      }));

  return {
    projects,
    rows,
    sessions: splits,
    trace,
    loose: [...looseCalls.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, calls]) => ({ name: redact(name).text, calls })),
    report: {
      chunks: rows.length,
      sessions: sessions.length,
      sessionsRead,
      roots: roots.length,
      projects: ordered.length,
      placed,
      moved,
      byProject: ordered.map((key, i) => ({ name: shown(key), chunks: perProject[i]!.chunks, proven: perProject[i]!.proven, sessions: perProject[i]!.sessions.size })),
    },
  };
}

export function applySort(store: Store, plan: SortPlan): void {
  store.replaceSort(plan.projects, plan.rows);
}

/** Plain-language summary: counts and project names, never conversation text. */
export function sortSummary(r: SortReport): string[] {
  const pct = (n: number) => (r.chunks === 0 ? '0%' : `${((100 * n) / r.chunks).toFixed(1)}%`);
  const row = (label: string, n: number, what: string) => `  ${label.padEnd(10)} ${String(n).padStart(6)}  ${pct(n).padStart(6)}  ${what}`;
  const lines = [
    `${r.chunks.toLocaleString('en-US')} chunks from ${r.sessions} sessions (${r.sessionsRead} with a transcript still on disk), sorted into ${r.projects} projects.`,
    row('proven', r.placed.proven, 'the tool calls after that prompt worked in one project'),
    row('shared', r.placed.shared, 'they touched several; filed under the one with most of the work'),
    row('follows', r.placed.follows, 'talk with no file work, next to work on that project'),
    row('unsorted', r.placed.unsorted, 'nothing proves a project, so none was guessed'),
  ];
  if (r.placed.asStarted > 0) lines.push(row('as started', r.placed.asStarted, 'no transcript left; kept the folder the session was started in'));
  lines.push(`${r.moved.toLocaleString('en-US')} chunks (${pct(r.moved)}) are now in a different project from the folder their session was started in.`, '');
  const width = Math.min(40, Math.max(8, ...r.byProject.map((p) => p.name.length)));
  for (const p of r.byProject) lines.push(`  ${p.name.slice(0, width).padEnd(width)} ${String(p.chunks).padStart(6)} chunks  ${String(p.proven).padStart(6)} proven  ${String(p.sessions).padStart(3)} session${p.sessions === 1 ? '' : 's'}`);
  return lines;
}

/** One line per exchange of a traced session: when, how many chunks, where it went and on what evidence. */
export function traceLines(trace: readonly TraceRow[]): string[] {
  return trace.map((x) => {
    const evidence = x.evidence.length === 0 ? 'nothing that names a project' : x.evidence.map((e) => `${e.project} ${e.weight}`).join(', ');
    return `${x.at ?? '(undated)       '} ${String(x.chunks).padStart(4)} chunks  ${(x.project ?? 'Unsorted').padEnd(24)} ${x.placed.padEnd(9)} ${evidence}`;
  });
}

/** One line per session: where it was started and where its chunks went. For checking the sort by eye. */
export function sessionLines(sessions: readonly SessionSplit[]): string[] {
  return sessions.map((s) => {
    const parts = s.parts.map((p) => `${p.project} ${p.chunks}${p.placed === 'proven' ? '' : ` (${p.placed})`}`).join(', ');
    return `${s.day} ${s.id} ${String(s.chunks).padStart(5)} chunks, started in ${s.startedIn ?? '(not a project folder)'}: ${parts}`;
  });
}
