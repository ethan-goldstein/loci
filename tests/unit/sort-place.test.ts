import { describe, expect, it } from 'vitest';
import { commandRefs, firstWord } from '../../src/sort/command.ts';
import { toolRefs } from '../../src/sort/evidence.ts';
import { absolute, findRoots, isMedia, launchFolder, placeOf, repoOf, reposIn, reposUnder } from '../../src/sort/place.ts';
import type { Layout } from '../../src/sort/place.ts';
import { HOME, fakeDisk } from './sort-disk.ts';

// Every folder and file name here is invented.
const ROOT = `${HOME}/code`;
const layout: Layout = { home: HOME, roots: [ROOT] };
const disk = fakeDisk({
  dirs: [`${ROOT}/atlas/src`, `${ROOT}/birch`, `${ROOT}/cedar`, `${HOME}/Downloads/Ember Site/app`, `${HOME}/Documents - Sam’s Laptop`, `${HOME}/sidework`, `${HOME}/Library/Caches`],
  files: [`${ROOT}/atlas/src/main.ts`, `${ROOT}/atlas/README.md`, `${ROOT}/birch/README.md`],
  repos: { [`${ROOT}/atlas`]: 'git@github.com:samdev/atlas.git', [`${HOME}/Downloads/Ember Site/app`]: 'https://github.com/samdev/ember-app' },
});
const project = (root: string, inside: boolean, sub: string | null, outside = false) => ({ kind: 'project', root, inside, outside, sub });

describe('placeOf', () => {
  it('files a path in a work root under the child folder it is in', () => {
    expect(placeOf(`${ROOT}/atlas/src/main.ts`, layout, disk)).toEqual(project(`${ROOT}/atlas`, true, 'src'));
    expect(placeOf(`${ROOT}/atlas`, layout, disk)).toEqual(project(`${ROOT}/atlas`, false, null));
  });

  it('uses the name the disk has, whatever the case or trailing punctuation in the path', () => {
    expect(placeOf(`${ROOT}/Atlas/src/main.ts`, layout, disk)).toEqual(project(`${ROOT}/atlas`, true, 'src'));
    expect(placeOf(`${ROOT}/birch).`, layout, disk)).toEqual(project(`${ROOT}/birch`, false, null));
  });

  it('counts a folder that is gone only through what was touched inside it', () => {
    expect(placeOf(`${ROOT}/ghost/src/a.ts`, layout, disk)).toEqual(project(`${ROOT}/ghost`, true, 'src'));
    expect(placeOf(`${ROOT}/ghost`, layout, disk)).toEqual(project(`${ROOT}/ghost`, false, null));
  });

  it('treats a file sitting directly in a work root or on a shelf as a loose file', () => {
    expect(placeOf(`${ROOT}/notes.md`, layout, disk)).toEqual({ kind: 'file', dir: ROOT, name: 'notes.md' });
    expect(placeOf(`${HOME}/Downloads/report.pdf`, layout, disk)).toEqual({ kind: 'file', dir: `${HOME}/Downloads`, name: 'report.pdf' });
  });

  it('treats a synced copy of a shelf as a shelf, not as a project', () => {
    expect(placeOf(`${HOME}/Documents - Sam’s Laptop/plan.docx`, layout, disk)).toEqual({ kind: 'file', dir: `${HOME}/Documents - Sam’s Laptop`, name: 'plan.docx' });
  });

  it('finds a project one level down on a shelf, and in the home folder', () => {
    expect(placeOf(`${HOME}/Downloads/Ember Site/app/index.html`, layout, disk)).toEqual(project(`${HOME}/Downloads/Ember Site`, true, 'app', true));
    expect(placeOf(`${HOME}/sidework/run.py`, layout, disk)).toEqual(project(`${HOME}/sidework`, true, 'run.py', true));
  });

  it('takes a folder in the home folder with a project’s name to be that project', () => {
    expect(placeOf(`${HOME}/atlas/old/main.ts`, layout, disk)).toEqual(project(`${ROOT}/atlas`, true, 'old'));
  });

  it('ignores git internals and the assistant’s settings, but not a worktree kept under them', () => {
    expect(placeOf(`${ROOT}/atlas/.git/config`, layout, disk)).toBeNull();
    expect(placeOf(`${ROOT}/atlas/.claude/settings.json`, layout, disk)).toBeNull();
    expect(placeOf(`${ROOT}/atlas/.claude/worktrees/fix-1/src/main.ts`, layout, disk)).toEqual(project(`${ROOT}/atlas`, true, 'src'));
    expect(placeOf(`${ROOT}/atlas/.claude/worktrees/fix-1`, layout, disk)).toEqual(project(`${ROOT}/atlas`, false, null));
  });

  it('says nothing about hidden, system, wildcard or outside paths', () => {
    for (const p of [ROOT, `${ROOT}/.cache/x`, `${ROOT}/*/src`, `${HOME}/.config/tool/x`, `${HOME}/Library/Caches/x`, `${HOME}/Downloads`, `${HOME}/todo.txt`, '/tmp/build/x', '/etc/hosts']) {
      expect(placeOf(p, layout, disk), p).toBeNull();
    }
  });
});

describe('paths and repositories', () => {
  it('makes what a tool call wrote absolute', () => {
    expect(absolute('~/code/atlas/', null, HOME)).toBe(`${ROOT}/atlas`);
    expect(absolute('My\\ Notes/a.txt', `${HOME}/Downloads`, HOME)).toBe(`${HOME}/Downloads/My Notes/a.txt`);
    expect(absolute('../birch/x', `${ROOT}/atlas`, HOME)).toBe(`${ROOT}/birch/x`);
    expect(absolute('src/a.ts', null, HOME)).toBeNull();
    expect(absolute(42, ROOT, HOME)).toBeNull();
  });

  it('cuts the hidden part off the folder a session was started in', () => {
    expect(launchFolder(`${ROOT}/atlas/.claude/worktrees/fix-1`)).toBe(`${ROOT}/atlas`);
    expect(launchFolder(`${ROOT}/atlas`)).toBe(`${ROOT}/atlas`);
  });

  it('finds work roots from where sessions were started: three children or more', () => {
    expect(findRoots([`${ROOT}/atlas`, `${ROOT}/birch`, `${ROOT}/cedar/.claude/worktrees/w`], HOME)).toEqual([ROOT]);
    expect(findRoots([`${ROOT}/atlas`, `${ROOT}/birch`, `${ROOT}/Atlas`], HOME)).toEqual([]);
    // The home folder itself is never a root, however many sessions start in its children.
    expect(findRoots([`${HOME}/a`, `${HOME}/b`, `${HOME}/c`], HOME)).toEqual([]);
  });

  it('reads a repository out of an address or a command', () => {
    expect(repoOf('git@github.com:samdev/atlas.git')).toBe('samdev/atlas');
    expect(repoOf('https://token@github.com/SamDev/Ember-App/')).toBe('samdev/ember-app');
    expect(repoOf('https://example.com/samdev/atlas')).toBeNull();
    expect(reposIn('gh pr list --repo samdev/dune-app && open https://samdev.github.io/atlas/ and git clone https://github.com/samdev/birch.git.')).toEqual(['samdev/birch', 'samdev/atlas', 'samdev/dune-app']);
  });

  it('lists the repositories kept in a project folder', () => {
    expect(reposUnder(`${ROOT}/atlas`, false, disk)).toEqual({ isRepo: true, repos: ['samdev/atlas'] });
    expect(reposUnder(`${ROOT}/birch`, false, disk)).toEqual({ isRepo: false, repos: [] });
    // A folder outside the work roots that only holds repositories counts through them.
    expect(reposUnder(`${HOME}/Downloads/Ember Site`, true, disk)).toEqual({ isRepo: true, repos: ['samdev/ember-app'] });
  });

  it('knows pictures, video and sound', () => {
    expect(isMedia('hero.PNG')).toBe(true);
    expect(isMedia('notes.md')).toBe(false);
  });
});

describe('commandRefs', () => {
  const cwd = `${ROOT}/atlas`;
  const refs = (command: unknown) => commandRefs(command, cwd, HOME, disk);

  it('counts tooling, and a file named in the folder, as work in the folder the command ran in', () => {
    for (const command of ['git status', 'npm run build', 'FOO=1 npm test', 'npx tsc --noEmit', 'npx --no-install vitest run', 'pytest -q', 'cat src/main.ts']) {
      expect(refs(command), command).toEqual([{ path: cwd, how: 'b' }]);
    }
  });

  it('records a command that names nothing as having merely run there', () => {
    for (const command of ['curl -s http://localhost:3000/health', 'echo src/main.ts', 'sleep 5', 'ls $OUT/x', 'npx serve .', 'cat src/missing.ts', 'gh pr list']) {
      expect(refs(command), command).toEqual([{ path: cwd, how: 'c' }]);
    }
  });

  it('follows a leading cd, on one line or the next', () => {
    expect(refs('cd ~/code/birch && npm test')).toEqual([{ path: `${ROOT}/birch`, how: 'b' }]);
    expect(refs('cd ~/code/birch\nnpx vitest run')).toEqual([{ path: `${ROOT}/birch`, how: 'b' }]);
    // Moving to where the command already is says nothing.
    expect(refs(`cd ${cwd} && ls`)).toEqual([{ path: cwd, how: 'c' }]);
  });

  it('reads the shell’s own names for the home folder and the current one', () => {
    expect(refs('cd "$HOME/Downloads/Ember Site/app" && node build.js')).toEqual([{ path: `${HOME}/Downloads/Ember Site/app`, how: 'b' }]);
    // $PWD is the folder the command is in after the cd, not the one it started in.
    expect(refs('cd ~/code/birch && cat "$PWD/README.md"')).toEqual([
      { path: `${ROOT}/birch/README.md`, how: 'b' },
      { path: `${ROOT}/birch`, how: 'b' },
    ]);
  });

  it('finds paths with quoted or escaped parts, and then does not add the folder it ran in', () => {
    expect(refs('cp ~/Downloads/"Ember Site"/a.css ~/code/birch/a.css')).toEqual([
      { path: `${HOME}/Downloads/Ember Site/a.css`, how: 'b' },
      { path: `${ROOT}/birch/a.css`, how: 'b' },
    ]);
    expect(refs(`open '${HOME}/Downloads/Ember Site/app/index.html'`)).toEqual([{ path: `${HOME}/Downloads/Ember Site/app/index.html`, how: 'b' }]);
  });

  it('survives input that is not a command', () => {
    expect(refs(undefined)).toEqual([]);
    expect(refs('')).toEqual([]);
    expect(commandRefs('ls', null, HOME, disk)).toEqual([]);
    expect(firstWord('FOO=1 BAR="x y" /usr/bin/env node')).toBe('env');
  });
});

describe('toolRefs', () => {
  const cwd = `${ROOT}/atlas`;
  it('reads where each kind of tool call worked', () => {
    expect(toolRefs({ name: 'Write', input: { file_path: `${cwd}/src/new.ts` } }, cwd, HOME, disk)).toEqual({ refs: [{ path: `${cwd}/src/new.ts`, how: 'w' }], repos: [] });
    expect(toolRefs({ name: 'Read', input: { file_path: '~/Downloads/report.pdf' } }, cwd, HOME, disk)).toEqual({ refs: [{ path: `${HOME}/Downloads/report.pdf`, how: 'r' }], repos: [] });
    expect(toolRefs({ name: 'Grep', input: { pattern: 'x', path: `${ROOT}/birch` } }, cwd, HOME, disk).refs).toEqual([{ path: `${ROOT}/birch`, how: 'r' }]);
    // A search with no path looks where the session is, which says as little as a bare command.
    expect(toolRefs({ name: 'Grep', input: { pattern: 'x' } }, cwd, HOME, disk).refs).toEqual([{ path: cwd, how: 'c' }]);
    expect(toolRefs({ name: 'Bash', input: { command: 'gh pr list --repo samdev/dune-app' } }, cwd, HOME, disk)).toEqual({ refs: [{ path: cwd, how: 'c' }], repos: ['samdev/dune-app'] });
    expect(toolRefs({ name: 'WebFetch', input: { url: 'https://github.com/samdev/atlas/issues/3' } }, cwd, HOME, disk)).toEqual({ refs: [], repos: ['samdev/atlas'] });
    expect(toolRefs({ name: 'Write' }, cwd, HOME, disk)).toEqual({ refs: [], repos: [] });
  });
});
