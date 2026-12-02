import path from 'node:path';

/**
 * Which project does a path belong to?
 *
 * A session is stored under the folder it was started in, but people start a session in one
 * folder and work in another. The tool calls say where the work really went: each one names a
 * file or runs in a folder. This file turns such a path into a place. It is pure: everything it
 * needs to know about the disk comes in through `Disk`, so the rules can be tested with invented
 * folders.
 *
 * The rules, in order:
 *   - A "work root" is a folder whose children are projects (found from where sessions were
 *     started, or named in the private rules file). A path inside a work root belongs to the
 *     child folder it is in.
 *   - Elsewhere under the home folder, the top folder is a candidate: `~/<folder>`, or one level
 *     down inside Downloads, Desktop or Documents. A candidate only counts as a project if it is a
 *     git repository or a stored session wrote files into it (decided later, in `knownProjects`).
 *   - A file sitting directly in a work root, or in Downloads, Desktop or Documents, is a loose
 *     file. It belongs to no project unless a private rule says otherwise.
 *   - Hidden folders, system folders, temporary folders and anything outside the home folder say
 *     nothing.
 */

export interface Disk {
  /** True when `p` is a folder that exists now. */
  isDir(p: string): boolean;
  /** True when `p` exists now. */
  exists(p: string): boolean;
  /** Names of the visible folders directly inside `p`. Empty when it cannot be read. */
  dirs(p: string): string[];
  /** The `origin` address in the folder's own git settings, or null. */
  remote(p: string): string | null;
  /** True when `p` holds a `.git` entry. */
  isRepo(p: string): boolean;
}

export interface Layout {
  home: string;
  /** Folders whose direct children are projects, longest first. */
  roots: string[];
}

export type Place =
  /** `inside` is false when the path is the project folder itself rather than something in it. */
  | { kind: 'project'; root: string; inside: boolean; outside: boolean; sub: string | null }
  | { kind: 'file'; dir: string; name: string };

/** Folders in the home folder that hold loose files and, one level down, sometimes projects. */
const SHELVES = new Set(['downloads', 'desktop', 'documents']);
/** Folders in the home folder that never hold project work. */
const SYSTEM = new Set(['library', 'applications', 'pictures', 'movies', 'music', 'public']);
/** Punctuation a path picks up when it is cut out of a sentence or a command. */
const TRAILING = /[)\],.:;'"]+$/;
/** A glob or a shell variable: the path names no single place. */
const wild = (s: string) => /[*?$[{]/.test(s);
const looksLikeFile = (name: string) => /\.[A-Za-z0-9]{1,8}$/.test(name);

/** Pictures, video and sound are pulled into whatever is being built; on their own they say nothing. */
const MEDIA = /\.(png|jpe?g|gif|webp|heic|svg|mp4|mov|webm|m4v|mp3|m4a|wav|aiff?|flac)$/i;
export const isMedia = (name: string) => MEDIA.test(name);

const under = (dir: string, p: string) => p.startsWith(dir + path.sep);

/** The name the disk uses for `name` inside `dir` (the disk may ignore case), or null. */
function onDisk(disk: Disk, dir: string, name: string): string | null {
  const names = disk.dirs(dir);
  const low = name.toLowerCase();
  const exact = names.find((n) => n === name) ?? names.find((n) => n.toLowerCase() === low);
  if (exact) return exact;
  const trimmed = name.replace(TRAILING, '');
  if (trimmed === name || trimmed === '') return null;
  return names.find((n) => n.toLowerCase() === trimmed.toLowerCase()) ?? null;
}

/** Turns what a tool call wrote (`~/x`, `a\ b`, `../y`) into an absolute path, or null. */
export function absolute(raw: unknown, cwd: string | null, home: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) return null;
  let p = raw.replace(/\\(.)/g, '$1');
  if (p === '~') p = home;
  else if (p.startsWith('~/')) p = path.join(home, p.slice(2));
  if (!path.isAbsolute(p)) {
    if (!cwd) return null;
    p = path.resolve(cwd, p);
  }
  p = path.normalize(p);
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/**
 * A place inside a project. The assistant's own settings folder and git's internals are not work
 * on the project; a worktree kept under the settings folder is the project itself.
 */
function inProject(root: string, tail: string[], outside: boolean): Place | null {
  let rest = tail;
  if (rest[0] === '.git') return null;
  if (rest[0] === '.claude') {
    if (rest[1] !== 'worktrees' || rest.length < 3) return null;
    rest = rest.slice(3);
  }
  return { kind: 'project', root, inside: rest.length > 0, outside, sub: rest[0] ?? null };
}

export function placeOf(abs: string, layout: Layout, disk: Disk): Place | null {
  const { home } = layout;
  for (const root of layout.roots) {
    if (abs === root) return null; // looking at the whole work folder
    if (!under(root, abs)) continue;
    const rest = abs.slice(root.length + 1).split(path.sep);
    const first = rest[0]!;
    if (first.startsWith('.') || wild(first)) return null;
    const known = onDisk(disk, root, first);
    if (known) return inProject(path.join(root, known), rest.slice(1), false);
    const name = first.replace(TRAILING, '');
    if (name === '') return null;
    if (rest.length === 1 && looksLikeFile(name)) return { kind: 'file', dir: root, name };
    // A folder that is not there now. It only counts if something inside it was touched.
    return inProject(path.join(root, name), rest.slice(1), false);
  }
  if (!under(home, abs)) return null;
  const rest = abs.slice(home.length + 1).split(path.sep);
  const first = rest[0]!;
  if (first.startsWith('.') || wild(first)) return null;
  // A synced copy of a shelf ("Documents - Someone's Laptop") is the same kind of place.
  const low = first.replace(TRAILING, '').toLowerCase().replace(/ - .*$/, '');
  if (SYSTEM.has(low)) return null;
  if (SHELVES.has(low)) {
    if (rest.length === 1) return null;
    const shelf = path.join(home, onDisk(disk, home, first) ?? first);
    const second = rest[1]!;
    if (second.startsWith('.') || wild(second)) return null;
    const known = onDisk(disk, shelf, second);
    if (rest.length > 2 || known) return inProject(path.join(shelf, known ?? second), rest.slice(2), true);
    const name = second.replace(TRAILING, '');
    return name === '' ? null : { kind: 'file', dir: shelf, name };
  }
  if (rest.length === 1 && looksLikeFile(first)) return null;
  // A folder in the home folder with the name of a project is an older copy of that project.
  for (const root of layout.roots) {
    const twin = onDisk(disk, root, first);
    if (twin) return inProject(path.join(root, twin), rest.slice(1), false);
  }
  const known = onDisk(disk, home, first) ?? first.replace(TRAILING, '');
  if (known === '') return null;
  return inProject(path.join(home, known), rest.slice(1), true);
}

/** The folder a session was started in, without any hidden part (a worktree lives under one). */
export function launchFolder(cwd: string): string {
  const parts = path.normalize(cwd).split(path.sep);
  const hidden = parts.findIndex((part, i) => i > 0 && part.startsWith('.'));
  const kept = hidden < 0 ? parts : parts.slice(0, hidden);
  return kept.join(path.sep) || path.sep;
}

/**
 * Work roots, from where sessions were started: a folder under the home folder that is the parent
 * of at least three different launch folders. The home folder itself is never one.
 */
export function findRoots(launchCwds: Iterable<string>, home: string): string[] {
  const children = new Map<string, Set<string>>();
  for (const cwd of launchCwds) {
    const folder = launchFolder(cwd);
    const parent = path.dirname(folder);
    if (parent === folder || parent === home || !under(home, parent)) continue;
    let set = children.get(parent);
    if (!set) children.set(parent, (set = new Set()));
    set.add(folder.toLowerCase());
  }
  const roots = [...children.entries()].filter(([, set]) => set.size >= 3).map(([parent]) => parent);
  // A root inside another root's project is that project's own business, not a second root.
  const outer = roots.filter((r) => !roots.some((o) => o !== r && under(o, r)));
  return outer.sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** `owner/name` of a GitHub address, lower case, or null. Credentials in the address are ignored. */
export function repoOf(url: string | null): string | null {
  if (!url) return null;
  const m = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** Repositories named in a command or an address: `owner/name`, lower case. */
export function reposIn(text: string): string[] {
  const found = new Set<string>();
  // The full stop that ends a sentence goes first, then the `.git` of a clone address.
  const clean = (name: string) => name.replace(/[.,;:)]+$/, '').replace(/\.git$/, '');
  for (const m of text.matchAll(/github\.com[:/]([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)/g)) found.add(`${m[1]}/${clean(m[2]!)}`.toLowerCase());
  for (const m of text.matchAll(/\b([A-Za-z0-9_-]+)\.github\.io\/([A-Za-z0-9_.-]+)/g)) found.add(`${m[1]}/${clean(m[2]!)}`.toLowerCase());
  for (const m of text.matchAll(/(?:^|\s)(?:-R|--repo)[= ]+([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)/g)) found.add(`${m[1]}/${clean(m[2]!)}`.toLowerCase());
  return [...found];
}

/**
 * Repositories kept in a project folder: its own, or (for a folder outside the work roots that
 * only holds repositories) the ones one or two levels down. Returns `owner/name` strings.
 */
export function reposUnder(root: string, outside: boolean, disk: Disk): { isRepo: boolean; repos: string[] } {
  const repos = new Set<string>();
  let isRepo = disk.isRepo(root);
  const own = repoOf(disk.remote(root));
  if (own) repos.add(own);
  if (!isRepo && outside) {
    let looked = 0;
    const level1 = disk.dirs(root).slice(0, 40);
    const level2 = level1.flatMap((d) => disk.dirs(path.join(root, d)).slice(0, 20).map((e) => path.join(d, e)));
    for (const rel of [...level1, ...level2]) {
      if (++looked > 400) break;
      const dir = path.join(root, rel);
      if (!disk.isRepo(dir)) continue;
      isRepo = true;
      const r = repoOf(disk.remote(dir));
      if (r) repos.add(r);
    }
  }
  return { isRepo, repos: [...repos] };
}
