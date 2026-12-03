import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The page's side of a store that reloads: it remembers which copy it loaded and refuses to draw
 * an answer that came from a newer one. The server is replaced by a stub of `fetch`.
 */

const HEADER = 'x-loci-store';
const N = 2;
const KNN = 2;
const MANIFEST = { n: N, dim: 4, demo: true, model: 'demo-hash', textureSize: 2, knn: KNN, projects: [], clusters: [], sessions: 1, from: 0, to: 1 };
const BYTES: Record<string, number> = { pos: N * 3 * 4, home: N * 3 * 4, knn: N * KNN * 4, meta: N * 3 * 4, sentences: N, cluster: N, level: N, session: N * 4, placed: N };

type Api = typeof import('../../web/api.ts');
let api: Api;
let calls: string[];
/** Decides the version each request is answered with; null leaves the header out, as an older server would. */
let versionFor: (url: string, call: number) => string | null;
let failing: boolean;

function answer(url: string, version: string | null): Response {
  const headers: Record<string, string> = version === null ? {} : { [HEADER]: version };
  if (url.startsWith('/api/buffers/')) return new Response(new Uint8Array(BYTES[url.slice('/api/buffers/'.length)]!), { headers });
  if (url === '/api/manifest') return Response.json(MANIFEST, { headers });
  if (url === '/api/health') return Response.json({ ok: true, store: true }, { headers });
  if (url.startsWith('/api/search')) return Response.json({ ms: 1, mode: 'bm25', degraded: false, dense: 'none', folded: 0, hits: [], trace: [] }, { headers });
  return Response.json({ error: 'Not found' }, { status: 404 });
}

beforeEach(async () => {
  calls = [];
  failing = false;
  versionFor = () => 'v1';
  vi.stubGlobal('fetch', (input: string) => {
    if (failing) return Promise.reject(new TypeError('fetch failed'));
    calls.push(input);
    return Promise.resolve(answer(input, versionFor(input, calls.length)));
  });
  vi.resetModules(); // the module remembers the loaded version, so each test gets a fresh one
  api = await import('../../web/api.ts');
});
afterEach(() => vi.unstubAllGlobals());

describe('a page and a store that can reload', () => {
  it('loads the corpus and keeps working while the version stays the same', async () => {
    const stale = vi.fn();
    api.onStoreChanged(stale);
    const corpus = await api.loadCorpus();
    expect(corpus.manifest.n).toBe(N);
    expect(corpus.pos.length).toBe(N * 3);
    expect(calls.length).toBe(10);
    await expect(api.search('notes', 'bm25', null)).resolves.toMatchObject({ hits: [] });
    expect(stale).not.toHaveBeenCalled();
  });

  it('refuses an answer from a newer copy and says the store changed', async () => {
    const stale = vi.fn();
    api.onStoreChanged(stale);
    await api.loadCorpus();
    versionFor = () => 'v2';
    await expect(api.search('notes', 'bm25', null)).rejects.toBeInstanceOf(api.StoreChanged);
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it('loads again when the server swapped copies between two of the first requests', async () => {
    // Round one: the last three answers come from a newer copy. Round two is all the newer copy.
    versionFor = (_url, call) => (call <= 5 ? 'v1' : 'v2');
    const stale = vi.fn();
    api.onStoreChanged(stale);
    const corpus = await api.loadCorpus();
    expect(corpus.manifest.n).toBe(N);
    expect(calls.length).toBe(20);
    expect(stale).not.toHaveBeenCalled(); // nothing was loaded yet, so nothing was stale
    // It settled on the newer copy: an answer from it is accepted.
    await expect(api.search('notes', 'bm25', null)).resolves.toBeDefined();
  });

  it('gives up with a plain message when the store never holds still', async () => {
    versionFor = (_url, call) => `v${call}`;
    await expect(api.loadCorpus()).rejects.toThrow('kept changing while it loaded');
    expect(calls.length).toBe(30); // three rounds, then stop: never a loop
  });

  it('never calls anything stale when the server sends no version', async () => {
    versionFor = () => null;
    const stale = vi.fn();
    api.onStoreChanged(stale);
    await api.loadCorpus();
    await expect(api.search('notes', 'bm25', null)).resolves.toBeDefined();
    await api.checkStore();
    expect(calls.at(-1)).not.toBe('/api/health'); // nothing to compare, so nothing is asked
    expect(stale).not.toHaveBeenCalled();
  });

  it('passes a server error on as a message, not as a stale store', async () => {
    const stale = vi.fn();
    api.onStoreChanged(stale);
    await api.loadCorpus();
    await expect(api.chunk(0)).rejects.toThrow('Not found');
    expect(stale).not.toHaveBeenCalled();
  });
});

describe('checkStore', () => {
  it('asks nothing before a corpus is loaded', async () => {
    await api.checkStore();
    expect(calls).toEqual([]);
  });

  it('is silent while the copy is current', async () => {
    const stale = vi.fn();
    api.onStoreChanged(stale);
    await api.loadCorpus();
    await api.checkStore();
    expect(calls.at(-1)).toBe('/api/health');
    expect(stale).not.toHaveBeenCalled();
  });

  it('reports a newer copy once, without throwing', async () => {
    const stale = vi.fn();
    api.onStoreChanged(stale);
    await api.loadCorpus();
    versionFor = () => 'v2';
    await expect(api.checkStore()).resolves.toBeUndefined();
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the server cannot be reached', async () => {
    const stale = vi.fn();
    api.onStoreChanged(stale);
    await api.loadCorpus();
    failing = true;
    await expect(api.checkStore()).resolves.toBeUndefined();
    expect(stale).not.toHaveBeenCalled();
  });
});
