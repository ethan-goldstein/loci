import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from '../config.ts';

/**
 * Your own decisions about projects, kept in `projects.json` in the private store folder.
 *
 * The sort never guesses. Where the evidence cannot say something that you know, you say it here:
 *
 *   {
 *     "roots":  ["~/code"],
 *     "same":   { "~/code/old-name": "~/code/new-name" },
 *     "names":  { "~/code/new-name": "A nicer name" },
 *     "files":  [ { "contains": ["invoice"], "project": "~/code/bookkeeping" } ],
 *     "ignore": ["~/some-sdk"]
 *   }
 *
 *   roots   folders whose children are projects. Left out, they are found from where sessions
 *           were started.
 *   same    work in the first folder belongs to the second (a renamed or copied folder).
 *   names   the name to show for a project, instead of its folder name.
 *   files   loose files (directly in a root, or in Downloads, Desktop or Documents) whose name
 *           contains one of the words belong to the project. First match wins. Case is ignored.
 *   ignore  folders that are tools rather than projects, and loose files (by full path) that belong
 *           to nothing; work in them counts for nothing.
 *
 * The file is private because it holds your folder names. It is read, never written, by `loci sort`.
 */

export const RULES_FILE = 'projects.json';

export interface FileRule {
  contains: string[];
  project: string;
}

export interface Rules {
  roots: string[] | null;
  same: Map<string, string>;
  names: Map<string, string>;
  files: FileRule[];
  ignore: Set<string>;
}

export const NO_RULES: Rules = { roots: null, same: new Map(), names: new Map(), files: [], ignore: new Set() };

const MAX_ENTRIES = 500;
const MAX_TEXT = 400;

function fail(why: string): never {
  throw new Error(`${RULES_FILE}: ${why}`);
}

function text(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '' || v.length > MAX_TEXT) fail(`${what} must be a non-empty string of at most ${MAX_TEXT} characters`);
  return v;
}

function folder(v: unknown, what: string): string {
  const p = expandHome(text(v, what).trim());
  if (!path.isAbsolute(p)) fail(`${what} must be a full path or start with ~/`);
  const clean = path.normalize(p);
  return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

function list(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v) || v.length > MAX_ENTRIES) fail(`${what} must be a list of at most ${MAX_ENTRIES} entries`);
  return v;
}

function table(v: unknown, what: string): [string, unknown][] {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) fail(`${what} must be an object`);
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > MAX_ENTRIES) fail(`${what} holds more than ${MAX_ENTRIES} entries`);
  return entries;
}

export function parseRules(raw: unknown): Rules {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('the file must hold one object');
  const known = new Set(['roots', 'same', 'names', 'files', 'ignore']);
  for (const key of Object.keys(raw as object)) if (!known.has(key)) fail(`unknown key "${key.slice(0, 40)}" (expected roots, same, names, files or ignore)`);
  const o = raw as Record<string, unknown>;

  const roots = o.roots === undefined ? null : list(o.roots, 'roots').map((r) => folder(r, 'each root'));
  const same = new Map<string, string>();
  if (o.same !== undefined) for (const [from, to] of table(o.same, 'same')) same.set(folder(from, 'each key of same'), folder(to, 'each value of same'));
  for (const [from, to] of same) if (same.has(to)) fail(`same: "${path.basename(from)}" points to a folder that itself points elsewhere`);
  const names = new Map<string, string>();
  if (o.names !== undefined) for (const [dir, name] of table(o.names, 'names')) names.set(folder(dir, 'each key of names'), text(name, 'each name').trim().slice(0, 80));
  const files: FileRule[] = [];
  if (o.files !== undefined) {
    for (const entry of list(o.files, 'files')) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) fail('each entry of files must be an object with "contains" and "project"');
      const e = entry as Record<string, unknown>;
      const contains = list(e.contains, 'contains').map((c) => text(c, 'each word in contains').toLowerCase());
      if (contains.length === 0) fail('contains must hold at least one word');
      files.push({ contains, project: folder(e.project, 'project') });
    }
  }
  const ignore = new Set(o.ignore === undefined ? [] : list(o.ignore, 'ignore').map((r) => folder(r, 'each ignored folder')));
  return { roots, same, names, files, ignore };
}

/** Reads the private rules file, or returns no rules when there is none. */
export function loadRules(home: string): Rules {
  const file = path.join(home, RULES_FILE);
  if (!fs.existsSync(file)) return NO_RULES;
  if (fs.statSync(file).size > 1_000_000) fail('the file is larger than 1 MB');
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('not valid JSON');
  }
  return parseRules(raw);
}

/** The project a loose file belongs to by its name, or null. */
export function projectOfFile(name: string, rules: Rules): string | null {
  const low = name.toLowerCase();
  for (const rule of rules.files) if (rule.contains.some((word) => low.includes(word))) return rule.project;
  return null;
}
