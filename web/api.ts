/**
 * Where the viewer gets its data. Normally that is the LOCI server on this machine (same origin,
 * loopback only). In the public demo build there is no server: the same calls are answered by an
 * engine running in the page (provider-static.ts). The rest of the viewer cannot tell which.
 */

/** True only in the public demo build (`vite build --mode pages`); the code below it is dropped otherwise. */
export const STATIC = import.meta.env.MODE === 'pages';
const provider = STATIC ? import('./provider-static.ts') : null;

export interface Manifest {
  n: number;
  dim: number;
  demo: boolean;
  model: string;
  textureSize: number;
  knn: number;
  projects: { index: number; name: string; count: number }[];
  /** The entry of `projects` that holds chunks no project could be proven for, when there is one. */
  unsorted?: number;
  /** On a sorted history: how many chunks came by their project in each way, by code (see palette.ts). */
  placed?: number[];
  clusters: { index: number; size: number; words: string[] }[];
  sessions: number;
  from: number;
  to: number;
  hnsw: { M: number; M0: number; efConstruction: number; maxLevel: number; meanDegree0: number };
}

export interface Described {
  particle: number;
  chunkId: number;
  project: string;
  role: 'human' | 'assistant';
  date: string;
  session: string | null;
  text: string;
}

export interface Hit extends Described {
  score: number;
  similarity: number | null;
  denseRank: number;
  bm25Rank: number;
}

/** [layer, particle, parent particle or -1, similarity] */
export type TraceStep = [number, number, number, number];

export interface SearchResponse {
  ms: number;
  mode: string;
  degraded: boolean;
  dense: 'hnsw' | 'exact' | 'none';
  /** Near-copies left out of the list. */
  folded: number;
  hits: Hit[];
  trace: TraceStep[];
}

export interface ChunkResponse extends Described {
  level: number;
  neighbours: (Described & { similarity: number })[];
}

export type Mode = 'hybrid' | 'dense' | 'bm25' | 'recent';

/**
 * The local server reads the store once and reloads it when a command changes it. Each loaded copy
 * has a version, sent in this header with every answer. A particle number only means something
 * within one copy, so an answer from a newer copy cannot be drawn on this page's particles: the
 * page has to load again. (The public demo has no server and nothing to go stale.)
 */
const STORE_HEADER = 'x-loci-store';
let storeVersion: string | null = null;
let whenStoreChanges: (() => void) | null = null;

/** Thrown in place of an answer that belongs to a newer copy of the store than this page holds. */
export class StoreChanged extends Error {
  constructor() {
    super('Your history was updated. Reloading…');
    this.name = 'StoreChanged';
  }
}

/** Registers what to do when the server turns out to hold a newer copy of the store. */
export function onStoreChanged(fn: () => void): void {
  whenStoreChanges = fn;
}

async function request(url: string, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(url, { signal, credentials: 'omit', cache: 'no-store' });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
  const version = res.headers.get(STORE_HEADER);
  if (storeVersion !== null && version !== null && version !== storeVersion) {
    whenStoreChanges?.();
    throw new StoreChanged();
  }
  return res;
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await (await request(url, signal)).json()) as T;
}

/** Asks the server whether its copy of the store is still the one this page loaded. Never throws. */
export async function checkStore(): Promise<void> {
  if (provider || storeVersion === null) return;
  try {
    await request('/api/health');
  } catch {
    // Offline, or stale: a stale answer has already called the handler.
  }
}

export interface Corpus {
  manifest: Manifest;
  /** Starting positions (PCA projection). */
  pos: Float32Array;
  /** Settled positions (layout of the index's neighbour graph). */
  home: Float32Array;
  knn: Uint32Array;
  meta: Uint32Array;
  /** Rough sentence count per particle (1 to 10). */
  sentences: Uint8Array;
  /** Index into `manifest.clusters` per particle. */
  cluster: Uint8Array;
  /** Highest layer of the index graph each particle is on (0 for most). */
  level: Uint8Array;
  /** Which conversation each particle belongs to, numbered in the order the conversations began. */
  session: Uint32Array;
  /** How each particle came by its project, as a code (see palette.ts). All zero on a history that was never sorted. */
  placed: Uint8Array;
}

export async function loadCorpus(): Promise<Corpus> {
  return checked(provider ? await (await provider).loadCorpus() : await loadFromServer());
}

const BUFFERS = ['pos', 'home', 'knn', 'meta', 'sentences', 'cluster', 'level', 'session', 'placed'] as const;

async function loadFromServer(attempt = 0): Promise<Corpus> {
  storeVersion = null; // nothing is loaded yet, so nothing can be stale
  const [first, ...rest] = await Promise.all([request('/api/manifest'), ...BUFFERS.map((name) => request(`/api/buffers/${name}`))]);
  const responses = [first!, ...rest];
  // Ten requests, and the server may have swapped in a new copy between two of them.
  const versions = new Set(responses.map((r) => r.headers.get(STORE_HEADER)));
  if (versions.size > 1) {
    if (attempt < 2) return loadFromServer(attempt + 1);
    throw new Error('The store kept changing while it loaded. Reload the page in a moment.');
  }
  const manifest = (await first!.json()) as Manifest;
  const [pos, home, knn, meta, sentences, cluster, level, session, placed] = await Promise.all(rest.map((r) => r.arrayBuffer()));
  storeVersion = first!.headers.get(STORE_HEADER);
  return {
    manifest,
    pos: new Float32Array(pos!),
    home: new Float32Array(home!),
    knn: new Uint32Array(knn!),
    meta: new Uint32Array(meta!),
    sentences: new Uint8Array(sentences!),
    cluster: new Uint8Array(cluster!),
    level: new Uint8Array(level!),
    session: new Uint32Array(session!),
    placed: new Uint8Array(placed!),
  };
}

/** The buffers drive GPU indexing, so check their shape before trusting them. */
function checked(corpus: Corpus): Corpus {
  const { manifest } = corpus;
  const n = manifest.n;
  const ok =
    Number.isInteger(n) &&
    n >= 0 &&
    corpus.pos.length === n * 3 &&
    corpus.home.length === n * 3 &&
    corpus.knn.length === n * manifest.knn &&
    corpus.meta.length === n * 3 &&
    corpus.sentences.length === n &&
    corpus.cluster.length === n &&
    corpus.level.length === n &&
    corpus.session.length === n &&
    corpus.placed.length === n &&
    (manifest.placed === undefined || (Array.isArray(manifest.placed) && manifest.placed.every((count) => Number.isInteger(count) && count >= 0))) &&
    Array.isArray(manifest.clusters) &&
    Array.isArray(manifest.projects);
  if (!ok) throw new Error('The data does not match its manifest');
  return corpus;
}

export async function search(q: string, mode: Mode, project: number | null, signal?: AbortSignal): Promise<SearchResponse> {
  if (provider) return (await provider).search(q, mode, project);
  const params = new URLSearchParams({ q, mode, k: '12' });
  if (project !== null) params.set('project', String(project));
  return getJson<SearchResponse>(`/api/search?${params.toString()}`, signal);
}

export async function chunk(particle: number, signal?: AbortSignal): Promise<ChunkResponse> {
  if (provider) return (await provider).chunk(particle);
  return getJson<ChunkResponse>(`/api/chunk?particle=${particle}`, signal);
}

/** How alike one chunk is to every chunk, in particle order (1 for the chunk itself). */
export async function similar(particle: number, signal?: AbortSignal): Promise<Float32Array> {
  if (provider) return (await provider).similar(particle);
  return new Float32Array(await (await request(`/api/similar?particle=${particle}`, signal)).arrayBuffer());
}

export interface RepeatItem {
  text: string;
  kind: 'instruction' | 'task' | 'question' | 'statement';
  occurrences: number;
  sessions: number;
  projects: string[];
  first: number;
  last: number;
  particles: number[];
  variants: string[];
}

export interface RepeatsView {
  available: boolean;
  reason?: string;
  minSessions?: number;
  groups?: number;
  share?: number;
  items?: RepeatItem[];
}

export interface ProfileView {
  available: boolean;
  reason?: string;
  profile?: import('../src/insight/profile.ts').ProfileReport;
}

export async function profile(signal?: AbortSignal): Promise<ProfileView> {
  if (provider) return (await provider).profile();
  return getJson<ProfileView>('/api/profile', signal);
}

export async function repeats(signal?: AbortSignal): Promise<RepeatsView> {
  if (provider) return (await provider).repeats();
  return getJson<RepeatsView>('/api/repeats', signal);
}
