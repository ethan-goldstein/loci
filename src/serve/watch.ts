import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../config.ts';
import type { Config } from '../config.ts';

/**
 * Noticing that the store changed.
 *
 * The viewer's server reads the store once and answers from memory, so a server left running
 * would keep showing the corpus as it was when it started. This module is how it finds out that
 * `loci ingest`, `loci embed`, `loci repeats`, `loci profile` or `loci reset` has run since.
 *
 * It looks at file sizes and modification times only. It never opens the files, so it cannot
 * disturb a command that is writing them.
 */

export interface StoreStamp {
  /** The chunks and their vectors. A change here means the particles themselves changed. */
  corpus: string;
  /** The saved repeats and profile reports, which can be read again without rebuilding anything. */
  reports: string;
}

function mark(file: string, emptyIsAbsent = false): string {
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return st && !(emptyIsAbsent && st.size === 0) ? `${st.size}:${st.mtimeMs}` : '-';
  } catch {
    return '?'; // unreadable: still a state, and still different from readable
  }
}

export function storeStamp(cfg: Config): StoreStamp {
  const p = paths(cfg);
  return {
    // The write-ahead log is included because new chunks sit there until SQLite folds them into
    // the main file. An empty log holds nothing, and SQLite creates one for any reader that opens
    // the store (this server included), so an empty log counts the same as none. The index file is
    // left out on purpose: it is derived from the vectors, and the server itself rewrites it when
    // it extends the graph. Neither of the server's own traces may look like a change.
    corpus: [mark(p.db), mark(`${p.db}-wal`, true), mark(p.vectors)].join('|'),
    reports: [mark(path.join(cfg.home, 'repeats.json')), mark(path.join(cfg.home, 'profile.json'))].join('|'),
  };
}

/**
 * Says when a change has held still long enough to act on.
 *
 * An ingest writes for minutes. Reloading on the first changed byte would load a half-written
 * store and then load it again and again, so a change only counts once the files have looked the
 * same for the whole settle time.
 */
export class Settle {
  private current: string;
  private pending: string | null = null;
  private since = 0;
  private readonly settleMs: number;

  constructor(current: string, settleMs: number) {
    this.current = current;
    this.settleMs = settleMs;
  }

  /** True once `seen` differs from what is loaded and has stayed the same for the settle time. */
  due(seen: string, now: number): boolean {
    if (seen === this.current) {
      this.pending = null; // changed and changed back, or never changed
      return false;
    }
    if (seen !== this.pending) {
      this.pending = seen; // still moving: start the wait again
      this.since = now;
      return false;
    }
    return now - this.since >= this.settleMs;
  }

  /** Records what the running server now reflects. */
  accept(loaded: string): void {
    this.current = loaded;
    this.pending = null;
  }
}
