import path from 'node:path';
import type { Disk } from '../../src/sort/place.ts';

/**
 * A disk made of invented folders, for the sort tests. `dirs` and `files` are full paths; every
 * folder above one that is listed exists too. `repos` maps a folder to its origin address (null
 * for a repository with no remote).
 */
export function fakeDisk(spec: { dirs?: string[]; files?: string[]; repos?: Record<string, string | null> }): Disk {
  const dirs = new Set<string>();
  const addDir = (p: string) => {
    for (let d = p; d !== path.dirname(d); d = path.dirname(d)) dirs.add(d);
  };
  for (const d of spec.dirs ?? []) addDir(d);
  for (const f of spec.files ?? []) addDir(path.dirname(f));
  for (const r of Object.keys(spec.repos ?? {})) addDir(r);
  const files = new Set(spec.files ?? []);
  return {
    isDir: (p) => dirs.has(p),
    exists: (p) => dirs.has(p) || files.has(p),
    dirs: (p) => [...dirs].filter((d) => path.dirname(d) === p && !path.basename(d).startsWith('.')).map((d) => path.basename(d)).sort(),
    isRepo: (p) => Object.hasOwn(spec.repos ?? {}, p),
    remote: (p) => spec.repos?.[p] ?? null,
  };
}

/** The invented home folder the sort tests use. */
export const HOME = '/Users/sam';
