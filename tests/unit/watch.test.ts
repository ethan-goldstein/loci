import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { paths } from '../../src/config.ts';
import type { Config } from '../../src/config.ts';
import { Store } from '../../src/ingest/store.ts';
import { buildDemoStore } from '../../src/prove/demo.ts';
import { STORE_HEADER, startServer } from '../../src/serve/http.ts';
import type { RunningServer } from '../../src/serve/http.ts';
import { Settle, storeStamp } from '../../src/serve/watch.ts';
import { UNSORTED_KEY } from '../../src/sort/label.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loci-watch-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Repeats `probe` until it returns something, so a test waits for a reload instead of guessing how long one takes. */
async function until<T>(probe: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Settle', () => {
  it('waits until a change has held still for the settle time', () => {
    const s = new Settle('a', 100);
    expect(s.due('a', 0)).toBe(false);
    expect(s.due('b', 10)).toBe(false); // first sight of the change
    expect(s.due('b', 60)).toBe(false); // same, but not for long enough
    expect(s.due('b', 110)).toBe(true);
  });

  it('starts the wait again every time the store moves', () => {
    const s = new Settle('a', 100);
    expect(s.due('b', 0)).toBe(false);
    expect(s.due('c', 90)).toBe(false); // still being written
    expect(s.due('c', 150)).toBe(false); // 60 ms since it last moved
    expect(s.due('d', 180)).toBe(false);
    expect(s.due('d', 279)).toBe(false);
    expect(s.due('d', 280)).toBe(true);
  });

  it('forgets a change that went back to what is loaded', () => {
    const s = new Settle('a', 100);
    expect(s.due('b', 0)).toBe(false);
    expect(s.due('a', 50)).toBe(false);
    expect(s.due('b', 120)).toBe(false); // a new change, so a new wait
    expect(s.due('b', 219)).toBe(false);
    expect(s.due('b', 220)).toBe(true);
  });

  it('is quiet again once the new state is accepted', () => {
    const s = new Settle('a', 100);
    s.due('b', 0);
    expect(s.due('b', 100)).toBe(true);
    s.accept('b');
    expect(s.due('b', 500)).toBe(false);
    expect(s.due('c', 600)).toBe(false);
    expect(s.due('c', 700)).toBe(true);
  });
});

describe('storeStamp', () => {
  const home = path.join(tmp, 'stamp');
  const cfg: Config = { home, source: '', ollamaUrl: 'http://127.0.0.1:11434', embedModel: 'some-model', port: 0 };
  const p = paths(cfg);
  beforeAll(() => fs.mkdirSync(home, { recursive: true }));

  it('reads an empty directory as a state of its own', () => {
    expect(storeStamp(cfg)).toEqual({ corpus: '-|-|-', reports: '-|-' });
  });

  it('counts an empty write-ahead log the same as none, since any reader makes one', () => {
    const before = storeStamp(cfg);
    fs.writeFileSync(`${p.db}-wal`, '');
    expect(storeStamp(cfg)).toEqual(before);
    fs.rmSync(`${p.db}-wal`);
  });

  it('changes its corpus half when the database, its write-ahead log or the vectors change', () => {
    const seen = new Set([storeStamp(cfg).corpus]);
    for (const file of [p.db, `${p.db}-wal`, p.vectors]) {
      fs.writeFileSync(file, 'x');
      const next = storeStamp(cfg);
      expect(seen.has(next.corpus)).toBe(false);
      expect(next.reports).toBe('-|-');
      seen.add(next.corpus);
    }
    fs.appendFileSync(p.vectors, 'more');
    expect(seen.has(storeStamp(cfg).corpus)).toBe(false);
  });

  it('ignores the index file, which the server itself rewrites', () => {
    const before = storeStamp(cfg);
    fs.writeFileSync(p.hnsw, 'graph');
    expect(storeStamp(cfg)).toEqual(before);
  });

  it('changes only its reports half when a report is saved', () => {
    const before = storeStamp(cfg);
    fs.writeFileSync(path.join(home, 'profile.json'), '{}');
    const mid = storeStamp(cfg);
    expect(mid.corpus).toBe(before.corpus);
    expect(mid.reports).not.toBe(before.reports);
    fs.writeFileSync(path.join(home, 'repeats.json'), '{}');
    expect(storeStamp(cfg).reports).not.toBe(mid.reports);
  });

  it('notices a deleted store', () => {
    const before = storeStamp(cfg);
    fs.rmSync(p.db);
    expect(storeStamp(cfg).corpus).not.toBe(before.corpus);
  });
});

describe('a running server follows its store', () => {
  const home = path.join(tmp, 'store');
  let cfg: Config;
  let server: RunningServer | null = null;

  const get = (route: string) => fetch(`${server!.url}${route}`);
  /** The manifest and the version it came with, or null while the store cannot be read. */
  const manifest = async () => {
    const res = await get('/api/manifest');
    if (!res.ok) return null;
    return { n: ((await res.json()) as { n: number }).n, version: res.headers.get(STORE_HEADER) };
  };
  const start = async () => {
    // Port 0: the system picks a free one. Fast polling, so the tests do not sit and wait.
    server = await startServer({ ...cfg, port: 0 }, { quiet: true, pollMs: 15, settleMs: 60 });
  };

  beforeAll(async () => {
    cfg = await buildDemoStore(home, 300, 7);
  });
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it('labels every API answer with the version of the copy it came from', async () => {
    await start();
    const first = await manifest();
    expect(first?.n).toBe(300);
    expect(first?.version).toMatch(/^[0-9a-z]+\.1$/);
    const health = await get('/api/health');
    expect(await health.json()).toEqual({ ok: true, store: true });
    expect(health.headers.get(STORE_HEADER)).toBe(first!.version);
    const buffer = await get('/api/buffers/pos');
    expect(buffer.headers.get(STORE_HEADER)).toBe(first!.version);
    expect((await buffer.arrayBuffer()).byteLength).toBe(300 * 3 * 4);
    // Errors and files carry no version: there is nothing in them to go stale.
    expect((await get('/api/nope')).headers.get(STORE_HEADER)).toBeNull();
  });

  it('says how alike one chunk is to every chunk, as numbers only', async () => {
    await start();
    const first = await manifest();
    const res = await get('/api/similar?particle=7');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get(STORE_HEADER)).toBe(first!.version);
    const sims = new Float32Array(await res.arrayBuffer());
    expect(sims).toHaveLength(300);
    expect(sims[7]).toBeCloseTo(1, 4);
    for (const v of sims) expect(v).toBeLessThanOrEqual(1 + 1e-4);
    expect(Math.max(...Array.from(sims).filter((_, i) => i !== 7))).toBeLessThan(1);
    // It must name a real particle, as a whole number.
    for (const bad of ['', '?particle=', '?particle=300', '?particle=-1', '?particle=1.5', '?particle=abc', '?particle=9999999999']) {
      expect((await get(`/api/similar${bad}`)).status).toBe(400);
    }
  });

  it('answers a made-up buffer name with a plain 404', async () => {
    await start();
    for (const name of ['constructor', 'toString', '__proto__', 'nope']) {
      const res = await get(`/api/buffers/${name}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'No such buffer' });
    }
  });

  it('stays on the same copy while nothing changes, and is not set off by its own reading', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      server = await startServer({ ...cfg, port: 0 }, { pollMs: 15, settleMs: 60 });
      const first = await manifest();
      await new Promise((r) => setTimeout(r, 300)); // many looks, several settle times
      expect(await manifest()).toEqual(first);
      // Opening the store leaves traces beside it (an empty log, a saved index). None is a change.
      expect(said.mock.calls.map((c) => String(c[0])).filter((line) => /store (changed|was touched)|read again/.test(line))).toEqual([]);
    } finally {
      said.mockRestore();
    }
  });

  it('loads the store again after it is rebuilt, under a new version', async () => {
    await start();
    const first = await manifest();
    await buildDemoStore(home, 420, 7);
    const next = await until(async () => {
      const m = await manifest();
      return m && m.n === 420 ? m : null;
    }, 'the larger store to be served');
    expect(next.version).not.toBe(first!.version);
    // The new copy answers searches too, from the new text.
    const res = await get('/api/search?q=notes&mode=bm25&k=5');
    expect(res.status).toBe(200);
    expect(res.headers.get(STORE_HEADER)).toBe(next.version);
    expect(((await res.json()) as { hits: { particle: number }[] }).hits.every((h) => h.particle >= 0 && h.particle < 420)).toBe(true);
  });

  it('keeps the version when the files are rewritten with the same chunks in them', async () => {
    // Not quiet this time: the log line is the only sign that a look found nothing new.
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      server = await startServer({ ...cfg, port: 0 }, { pollMs: 15, settleMs: 60 });
      const first = await manifest();
      await buildDemoStore(home, first!.n, 7); // same documents, new files
      await until(async () => said.mock.calls.some((c) => String(c[0]).includes('holds the same chunks')), 'the server to look at the rewritten store');
      // Same particles, so a page that is open stays valid, and nothing was laid out again.
      expect(await manifest()).toEqual(first);
      expect(said.mock.calls.some((c) => String(c[0]).includes('now viewing'))).toBe(false);
      expect((await get('/api/search?q=notes&mode=bm25&k=3')).status).toBe(200);
    } finally {
      said.mockRestore();
    }
  });

  it('reads a saved report again without changing the version', async () => {
    await start();
    const first = await manifest();
    const profile = async () => (await (await get('/api/profile')).json()) as { available: boolean };
    expect((await profile()).available).toBe(false);
    fs.writeFileSync(path.join(home, 'profile.json'), JSON.stringify({ corpus: first!.n }));
    await until(async () => (await profile()).available, 'the saved profile to be served');
    // Same particles, so a page that is open stays valid.
    expect(await manifest()).toEqual(first);
    fs.rmSync(path.join(home, 'profile.json'));
    await until(async () => !(await profile()).available, 'the removed profile to be noticed');
  });

  it('shows the sorted projects once the store is sorted, and the first ones again when that is undone', async () => {
    await start();
    const first = await manifest();
    const full = async () => {
      const res = await get('/api/manifest');
      if (!res.ok) return null;
      return { ...((await res.json()) as { n: number; projects: { name: string; count: number }[]; unsorted?: number; placed?: number[] }), version: res.headers.get(STORE_HEADER) };
    };
    const before = await full();
    expect(before).not.toHaveProperty('unsorted');
    expect(before).not.toHaveProperty('placed');

    // What `loci sort` saves: the same chunks, each with a second label. Every third one is unsorted.
    const store = new Store(paths(cfg).db);
    store.replaceSort(
      [{ key: UNSORTED_KEY, name: 'Unsorted' }, { key: '~/code/atlas', name: 'atlas' }],
      Array.from({ length: first!.n }, (_, i) => ({ chunkId: i + 1, project: i % 3 === 0 ? 0 : 1, placed: i % 3 === 0 ? 0 : 1 })),
    );
    store.close();
    const sorted = await until(async () => {
      const m = await full();
      return m && m.unsorted !== undefined ? m : null;
    }, 'the sorted projects to be served');
    expect(sorted.version).not.toBe(first!.version);
    expect(sorted.n).toBe(first!.n);
    const unsortedCount = Math.ceil(first!.n / 3);
    expect(sorted.projects).toMatchObject([{ name: 'atlas', count: first!.n - unsortedCount }, { name: 'Unsorted', count: unsortedCount }]);
    expect(sorted.unsorted).toBe(1);
    // How each chunk came by its project is counted by code (0 unsorted, 1 proven) and shipped as one code per particle.
    expect(sorted.placed).toEqual([unsortedCount, first!.n - unsortedCount, 0, 0, 0]);
    const codes = async () => new Uint8Array(await (await get('/api/buffers/placed')).arrayBuffer());
    expect(await codes()).toHaveLength(first!.n);
    expect((await codes()).reduce((sum, code) => sum + code, 0)).toBe(first!.n - unsortedCount);

    // Sorting again can leave every chunk in its project and change only how it was proven to
    // belong there. A page can colour by that, so it is a new copy as well.
    const resort = new Store(paths(cfg).db);
    resort.replaceSort(
      [{ key: UNSORTED_KEY, name: 'Unsorted' }, { key: '~/code/atlas', name: 'atlas' }],
      Array.from({ length: first!.n }, (_, i) => ({ chunkId: i + 1, project: i % 3 === 0 ? 0 : 1, placed: i % 3 === 0 ? 0 : 2 })),
    );
    resort.close();
    const reproven = await until(async () => {
      const m = await full();
      return m && m.version !== sorted.version && (m.placed?.[2] ?? 0) > 0 ? m : null;
    }, 'the new proof to be served');
    expect(reproven.placed).toEqual([unsortedCount, 0, first!.n - unsortedCount, 0, 0]);
    expect(reproven.projects).toEqual(sorted.projects);
    expect((await codes()).reduce((sum, code) => sum + code, 0)).toBe(2 * (first!.n - unsortedCount));

    const again = new Store(paths(cfg).db);
    expect(again.clearSort()).toBe(first!.n);
    again.close();
    const back = await until(async () => {
      const m = await full();
      return m && m.unsorted === undefined && m.version !== reproven.version ? m : null;
    }, 'the first projects to be served again');
    expect(back).not.toHaveProperty('placed');
    expect(back.projects).toEqual(before!.projects);
  });

  it('stops answering from memory when the store is deleted, and recovers when it is back', async () => {
    await start();
    const first = await manifest();
    const p = paths(cfg);
    for (const f of [p.db, `${p.db}-wal`, `${p.db}-shm`, p.vectors, p.hnsw]) fs.rmSync(f, { force: true });
    const gone = await until(async () => {
      const res = await get('/api/manifest');
      return res.status === 503 ? res : null;
    }, 'the deleted store to stop being served');
    expect(((await gone.json()) as { error: string }).error).toContain('not readable right now');
    expect(gone.headers.get(STORE_HEADER)).toBeNull();
    // The process itself is still up, and says so.
    const health = await get('/api/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, store: false });
    expect((await get('/api/search?q=notes&mode=bm25')).status).toBe(503);

    await buildDemoStore(home, 300, 7);
    const back = await until(async () => {
      const m = await manifest();
      return m && m.n === 300 ? m : null;
    }, 'the rebuilt store to be served');
    expect(back.version).not.toBe(first!.version);
  });

  it('does not watch when told not to', async () => {
    server = await startServer({ ...cfg, port: 0 }, { quiet: true, watch: false, pollMs: 15, settleMs: 30 });
    const first = await manifest();
    fs.writeFileSync(path.join(home, 'profile.json'), JSON.stringify({ corpus: first!.n }));
    await new Promise((r) => setTimeout(r, 250));
    expect(((await (await get('/api/profile')).json()) as { available: boolean }).available).toBe(false);
    fs.rmSync(path.join(home, 'profile.json'));
  });
});
