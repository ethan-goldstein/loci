import path from 'node:path';
import { absolute } from './place.ts';
import type { Disk } from './place.ts';

/**
 * Where did a shell command work?
 *
 * A reference is an absolute path plus how strongly it says "work happened here":
 *   w  a file was written there
 *   r  a file was read there
 *   b  a command named that path, or plainly worked in that folder
 *   c  a command merely ran there and names nothing in it (`curl`, `echo`, a one-line script)
 *
 * The last kind matters because every command of a session runs in the folder the session was
 * started in unless it moves, so "ran there" alone says little about what the work was for.
 */

export type How = 'w' | 'r' | 'b' | 'c';

export interface Ref {
  path: string;
  how: How;
}

/** Programs that act on the folder they run in. */
const TOOLING = new Set(['make', 'pytest', 'vitest', 'tsc', 'cargo']);
const GIT_HERE = /^git\s+(status|add|commit|diff|log|push|pull|fetch|checkout|switch|branch|show|restore|reset|revert|merge|rebase|cherry-pick|stash|tag|rm|mv|clean|remote|init)\b/;
const NPM_HERE = /^(npm|pnpm|yarn)\s+(run|test|start|install|ci|i|exec)\b/;
/** The same tools started through `npx`: they check, test or build the folder they run in. */
const NPX_HERE = /^npx\s+(?:(?:--no-install|--yes|-y)\s+)?(tsc|vitest|jest|eslint|prettier|vite)\b/;
/** Programs whose arguments are words, not files. */
const TALK = new Set(['echo', 'printf']);

const LEADING_CD = /^\s*cd\s+("([^"\n]+)"|'([^'\n]+)'|((?:[^\s;&|\\]|\\.)+))[ \t]*(?:&&|;|\n)\s*/;
const ASSIGNMENTS = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wild = (s: string) => /[*?$[{]/.test(s);

/** The program a command starts with, after any `VAR=value` in front of it. */
export function firstWord(command: string): string {
  const word = command.trim().replace(ASSIGNMENTS, '').split(/\s+/)[0] ?? '';
  return path.basename(word);
}

export function commandRefs(command: unknown, cwd: string | null, home: string, disk: Disk): Ref[] {
  if (typeof command !== 'string' || command.length === 0) return [];
  // The shell's own name for the home folder is as good as the path.
  const text = command.slice(0, 8000).replace(/\$\{HOME\}|\$HOME\b/g, () => home);
  const refs = new Map<string, Ref>();
  const add = (raw: string, how: How) => {
    const abs = absolute(raw, cwd, home);
    if (abs && !refs.has(abs)) refs.set(abs, { path: abs, how });
  };

  // A leading `cd` moves the command; the rest of it runs there.
  let here = cwd;
  let rest = text;
  let moved = false;
  const cd = LEADING_CD.exec(text);
  if (cd) {
    const target = cd[2] ?? cd[3] ?? cd[4]!;
    const to = wild(target) ? null : absolute(target, cwd, home);
    if (to) {
      moved = to !== cwd;
      here = to;
      rest = text.slice(cd[0].length);
    }
  }
  // So is its name for the folder the command is in, once any `cd` has been followed.
  if (here) {
    const at = here;
    rest = rest.replace(/\$\{PWD\}|\$PWD\b/g, () => at);
  }

  // Paths under the home folder that the command names: whole quoted ones, and bare ones that may
  // have quoted or escaped parts (~/Downloads/"A B"/c, ~/x/A\ B/c).
  const h = esc(home);
  for (const m of rest.matchAll(new RegExp(`["']((?:~|${h})\\/[^"'\\n]+)["']`, 'g'))) add(m[1]!, 'b');
  for (const m of rest.matchAll(new RegExp(`(?:^|[\\s=(])((?:~|${h})(?:\\/(?:[^\\s"'\`;|&<>\\\\()\\/]|\\\\.|"[^"\\n]*"|'[^'\\n]*')*)+)`, 'g'))) {
    add(m[1]!.replace(/["']/g, ''), 'b');
  }

  if (!here) return [...refs.values()];
  const word = firstWord(rest);
  const trimmed = rest.trim().replace(ASSIGNMENTS, '');
  let worked = moved || TOOLING.has(word) || GIT_HERE.test(trimmed) || NPM_HERE.test(trimmed) || NPX_HERE.test(trimmed);
  if (!worked && !TALK.has(word)) {
    // Does it name a file that lives in the folder it ran in?
    const tokens = rest
      .split(/[\s;|&<>()='"`]+/)
      .filter((t) => t !== '' && t !== '.' && t !== '..' && !t.startsWith('-') && !t.startsWith('~') && !t.includes('://') && /[./]/.test(t) && !wild(t) && !path.isAbsolute(t))
      .slice(0, 30);
    for (const t of tokens) {
      const full = path.resolve(here, t);
      if (full.startsWith(here + path.sep) && disk.exists(full)) {
        worked = true;
        break;
      }
    }
  }
  // "Merely ran there" is only worth recording when the command names nothing else.
  if (worked) refs.set(here, { path: here, how: 'b' });
  else if (refs.size === 0) refs.set(here, { path: here, how: 'c' });
  return [...refs.values()];
}
