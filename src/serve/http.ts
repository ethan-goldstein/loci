import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from '../config.ts';
import { ollamaEmbedder } from '../embed/ollama.ts';
import { Engine } from '../engine.ts';
import type { Mode } from '../engine.ts';
import { DIVERSIFY_DEFAULT } from '../search/core.ts';
import { runProfile } from '../insight/profile.ts';
import type { ProfileReport } from '../insight/profile.ts';
import { runRepeats, templatedPrompts } from '../insight/repeats.ts';
import type { RepeatGroup, RepeatsReport } from '../insight/repeats.ts';
import { buildDemoStore, hashEmbedder } from '../prove/demo.ts';
import { buildViewerData } from './export.ts';
import type { ViewerData } from './export.ts';
import { shapeChunk, similarities, shapeSearch } from './shape.ts';
import type { Describe } from './shape.ts';
import { Settle, storeStamp } from './watch.ts';

/**
 * The local viewer's server. It exists to show one person their own data on their own machine,
 * and is built so it cannot do anything else (playbook section 3):
 *
 *   - binds 127.0.0.1 only, never a routable interface
 *   - checks Host and Origin, so a web page elsewhere cannot reach it through the browser
 *     (DNS rebinding and cross-site requests are both refused)
 *   - GET and HEAD only; there is nothing to write
 *   - every parameter is validated; SQL is never built from input
 *   - static files are confined to the build directory
 *   - errors are short messages, never stack traces or paths
 *
 * It answers from memory, so it also watches the store's files and loads the store again when a
 * command has changed it (see watch.ts). A server left running for weeks stays current.
 */

const DIST = fileURLToPath(new URL('../../dist/', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.binarypb': 'application/octet-stream',
  '.woff2': 'font/woff2',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ServerOptions {
  demo?: boolean;
  /** Extra origins allowed to call the API (the Vite dev server). */
  devOrigins?: string[];
  quiet?: boolean;
  /** Load the store again when its files change. On, except for the demo, whose data never changes. */
  watch?: boolean;
  /** How often to look at the store's files, in milliseconds. */
  pollMs?: number;
  /** How long a change must hold still before it is loaded, in milliseconds. */
  settleMs?: number;
}

/** One loaded copy of the store: everything a request is answered from. */
export interface Loaded {
  engine: Engine;
  data: ViewerData;
  /** The typed arrays of `data` as the bytes sent to the page. */
  buffers: Record<string, Buffer>;
  repeats: RepeatsView;
  profile: ProfileView;
  /** Changes whenever the particles do, so a page can tell that its copy is out of date. */
  version: string;
}

/** The response header that carries `Loaded.version` on every API answer. */
export const STORE_HEADER = 'x-loci-store';

const POLL_MS = 2000;
const SETTLE_MS = 6000;
/** How often to try again when a changed store could not be loaded and nothing has changed since. */
const RETRY_MS = 30_000;

export interface RunningServer {
  port: number;
  url: string;
  close: () => Promise<void>;
}

function intParam(q: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = q.get(name);
  if (raw === null || raw === '') return fallback;
  if (!/^\d{1,9}$/.test(raw)) throw new HttpError(400, `${name} must be a whole number`);
  const n = Number(raw);
  if (n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}`);
  return n;
}

/** What the viewer needs of a repeats report: groups as particle indices, or why there are none. */
export interface RepeatsView {
  available: boolean;
  reason?: string;
  minSessions?: number;
  groups?: number;
  share?: number;
  items?: (Omit<RepeatGroup, 'nodes'> & { particles: number[] })[];
}

export function repeatsView(report: RepeatsReport | null, engine: Engine, data: ViewerData): RepeatsView {
  if (!report) return { available: false, reason: 'Run `loci repeats` to compute this.' };
  // Chunk numbers in an old report may point at different text after a rebuild.
  if (report.corpus !== engine.n) return { available: false, reason: 'The store has changed since this was computed. Run `loci repeats` again.' };
  return {
    available: true,
    minSessions: report.minSessions,
    groups: report.groups,
    share: report.share,
    items: report.top.map(({ nodes, ...g }) => ({ ...g, particles: nodes.filter((nd) => nd >= 0 && nd < engine.n).map((nd) => data.rankOf[nd]!) })),
  };
}

/** What the viewer needs of a profile: the report, or why there is none. */
export interface ProfileView {
  available: boolean;
  reason?: string;
  profile?: ProfileReport;
}

export function profileView(report: ProfileReport | null, engine: Engine): ProfileView {
  if (!report) return { available: false, reason: 'Run `loci profile` to compute this.' };
  if (report.corpus !== engine.n) return { available: false, reason: 'The store has changed since this was computed. Run `loci profile` again.' };
  return { available: true, profile: report };
}

export function buffersOf(data: ViewerData): Record<string, Buffer> {
  const bytes = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  return { pos: bytes(data.pos), home: bytes(data.home), knn: bytes(data.knn), meta: bytes(data.meta), sentences: bytes(data.sentences), cluster: bytes(data.cluster), level: bytes(data.level), session: bytes(data.session), placed: bytes(data.placed) };
}

/**
 * `current` returns the copy of the store to answer from, or null while there is none to read.
 * It is asked once per request, so a reload can swap the copy between requests but never under one.
 */
export function createHandler(current: () => Loaded | null, port: number, opts: ServerOptions = {}) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(opts.devOrigins ?? [])]);
  for (const o of opts.devOrigins ?? []) hosts.add(new URL(o).host);

  async function api(url: URL, live: Loaded | null): Promise<{ type: string; body: Buffer | string }> {
    const q = url.searchParams;
    const route = url.pathname.slice('/api/'.length);
    const json = (v: unknown) => ({ type: TYPES['.json']!, body: JSON.stringify(v) });

    // Health says the process is up, whether or not there is a store to read.
    if (route === 'health') return json({ ok: true, store: live !== null });
    if (!live) throw new HttpError(503, 'The store is not readable right now. This server will load it again once it is.');
    const { engine, data } = live;
    const projectByIndex = data.manifest.projects;
    const describe: Describe = (node, chars) => {
      const d = engine.describe({ node, chunkId: node + 1, score: 0, sim: null, denseRank: 0, bm25Rank: 0 }, chars);
      return { particle: data.rankOf[node]!, chunkId: d.chunkId, project: d.project, role: d.role, date: d.date, session: d.session, text: d.text };
    };

    if (route === 'manifest') return json(data.manifest);
    if (route.startsWith('buffers/')) {
      const name = route.slice('buffers/'.length);
      // Own keys only, so a name like "constructor" is a plain 404.
      if (!Object.hasOwn(live.buffers, name)) throw new HttpError(404, 'No such buffer');
      return { type: 'application/octet-stream', body: live.buffers[name]! };
    }
    if (route === 'search') {
      const query = (q.get('q') ?? '').trim();
      if (query.length === 0) throw new HttpError(400, 'q is required');
      if (query.length > 512) throw new HttpError(400, 'q is too long (512 characters max)');
      const mode = (q.get('mode') ?? 'hybrid') as Mode;
      if (mode !== 'hybrid' && mode !== 'dense' && mode !== 'bm25' && mode !== 'recent') throw new HttpError(400, 'mode must be hybrid, dense, bm25 or recent');
      const k = intParam(q, 'k', 12, 1, 50);
      // Near-copies are folded unless the caller asks for the plain ranking with diverse=0.
      const diversify = intParam(q, 'diverse', 1, 0, 1) === 1 ? DIVERSIFY_DEFAULT : undefined;
      let projectId: number | undefined;
      if (q.has('project')) {
        const p = projectByIndex[intParam(q, 'project', 0, 0, Math.max(0, projectByIndex.length - 1))];
        projectId = engine.projects.find((x) => x.name === p?.name)?.id;
      }
      const t0 = performance.now();
      let res;
      let degraded = false;
      try {
        res = await engine.search(query, { k, mode, projectId, trace: true, diversify });
      } catch {
        if (mode === 'bm25') throw new HttpError(500, 'Search failed');
        res = await engine.search(query, { k, mode: 'bm25', projectId, diversify });
        degraded = true; // embedding model unreachable: keyword search still answers
      }
      return json(shapeSearch(res, describe, data.rankOf, { ms: performance.now() - t0, mode: degraded ? 'bm25' : mode, degraded }));
    }
    if (route === 'repeats') return json(live.repeats);
    if (route === 'profile') return json(live.profile);
    if (route === 'chunk') {
      const particle = intParam(q, 'particle', -1, 0, Math.max(0, engine.n - 1));
      if (particle < 0 || !q.has('particle')) throw new HttpError(400, 'particle is required');
      return json(shapeChunk(data.nodeAt[particle]!, engine.hnsw, describe));
    }
    if (route === 'similar') {
      // Numbers only: how alike the chosen chunk is to each chunk, in particle order.
      const particle = intParam(q, 'particle', -1, 0, Math.max(0, engine.n - 1));
      if (particle < 0 || !q.has('particle')) throw new HttpError(400, 'particle is required');
      const sims = similarities(engine.vectors, engine.dim, engine.n, data.nodeAt[particle]!, data.nodeAt);
      return { type: 'application/octet-stream', body: Buffer.from(sims.buffer, sims.byteOffset, sims.byteLength) };
    }
    throw new HttpError(404, 'Not found');
  }

  function staticFile(pathname: string): { type: string; body: Buffer } {
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, 'Bad path');
    }
    if (rel.includes('\0')) throw new HttpError(400, 'Bad path');
    if (rel === '/' || rel === '') rel = '/index.html';
    const full = path.normalize(path.join(DIST, rel));
    // Confinement: the resolved path must stay inside the build directory.
    if (!full.startsWith(DIST)) throw new HttpError(403, 'Forbidden');
    let st: fs.Stats;
    try {
      st = fs.statSync(full);
    } catch {
      throw new HttpError(404, 'Not found');
    }
    if (!st.isFile()) throw new HttpError(404, 'Not found');
    const type = TYPES[path.extname(full).toLowerCase()];
    if (!type) throw new HttpError(404, 'Not found');
    return { type, body: fs.readFileSync(full) };
  }

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const send = (status: number, type: string, body: Buffer | string, extra: Record<string, string> = {}) => {
      const buf = typeof body === 'string' ? Buffer.from(body) : body;
      res.writeHead(status, {
        'content-type': type,
        'content-length': String(buf.length),
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'cross-origin-resource-policy': 'same-origin',
        'cross-origin-opener-policy': 'same-origin',
        'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
        'cache-control': 'no-store',
        ...extra,
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
    };
    const fail = (status: number, message: string) => send(status, TYPES['.json']!, JSON.stringify({ error: message }));

    try {
      if (!hosts.has(req.headers.host ?? '')) return fail(403, 'Forbidden host');
      const origin = req.headers.origin;
      if (origin !== undefined && !origins.has(origin)) return fail(403, 'Forbidden origin');
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, TYPES['.json']!, JSON.stringify({ error: 'Method not allowed' }), { allow: 'GET, HEAD' });
      if ((req.url ?? '').length > 4096) return fail(414, 'URL too long');
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname.startsWith('/api/')) {
        const live = current();
        const out = await api(url, live);
        // The page compares this with the version it loaded, and reloads itself when they differ.
        return send(200, out.type, out.body, live ? { [STORE_HEADER]: live.version } : {});
      }
      const file = staticFile(url.pathname);
      return send(200, file.type, file.body);
    } catch (err) {
      if (err instanceof HttpError) return fail(err.status, err.message);
      if (!opts.quiet) console.error(`loci serve: request failed: ${err instanceof Error ? err.message : String(err)}`);
      return fail(500, 'Internal error');
    }
  };
}

function savedReport<T>(file: string): T | null {
  try {
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as T) : null;
  } catch {
    return null; // unreadable: treated as not computed
  }
}

/** The repeats and profile reports as last saved in the private store. */
function savedReports(cfg: Config, engine: Engine, data: ViewerData): { repeats: RepeatsView; profile: ProfileView } {
  return {
    repeats: repeatsView(savedReport<RepeatsReport>(path.join(cfg.home, 'repeats.json')), engine, data),
    profile: profileView(savedReport<ProfileReport>(path.join(cfg.home, 'profile.json')), engine),
  };
}

/** True when two engines hold the same chunks, vectors and names, so one layout serves both. */
export function sameCorpus(a: Engine, b: Engine): boolean {
  if (a.n !== b.n || a.dim !== b.dim || a.sessions.size !== b.sessions.size) return false;
  if (JSON.stringify(a.projects) !== JSON.stringify(b.projects)) return false;
  // Sorting again can leave every chunk in its project and still change how it was proven to
  // belong there, which the page can colour by.
  if ((a.placed === null) !== (b.placed === null)) return false;
  for (let i = 0; i < a.n; i++) {
    if (a.ts[i] !== b.ts[i] || a.project[i] !== b.project[i] || a.role[i] !== b.role[i] || a.sessionPk[i] !== b.sessionPk[i] || a.texts[i] !== b.texts[i]) return false;
    if (a.placed && b.placed && a.placed[i] !== b.placed[i]) return false;
  }
  const floats = a.n * a.dim;
  for (let i = 0; i < floats; i++) if (a.vectors[i] !== b.vectors[i]) return false;
  return true;
}

/**
 * Opens the private store and prepares everything the viewer is served from.
 *
 * Given the copy being replaced, it first checks whether the store holds the same chunks as
 * before. A command can touch the files without changing what is in them (`loci ingest` with
 * nothing new to read, say). Then the layout, which is the slow part, is kept, and so is the
 * version, so pages that are open stay valid.
 */
function loadStore(cfg: Config, version: () => string, prev: Loaded | null = null): Loaded {
  // The viewer shows the projects `loci sort` worked out, when the store has been sorted.
  const engine = Engine.open(cfg, { embedder: ollamaEmbedder(cfg.ollamaUrl, cfg.embedModel, 20_000, 0), save: true, labels: 'sorted' });
  try {
    if (prev && sameCorpus(prev.engine, engine)) return { ...prev, engine, ...savedReports(cfg, engine, prev.data) };
    const data = buildViewerData(engine, { demo: false, model: cfg.embedModel });
    return { engine, data, buffers: buffersOf(data), ...savedReports(cfg, engine, data), version: version() };
  } catch (err) {
    engine.close();
    throw err;
  }
}

/** Builds the invented demo corpus. Its reports are computed on the spot: fast, and no model needed. */
async function loadDemo(version: string): Promise<Loaded> {
  // Demo data lives in a throwaway temp directory and is rebuilt on every start.
  const dir = path.join(os.tmpdir(), `loci-demo-${process.pid}`);
  const demoCfg = await buildDemoStore(dir, 6000, 7, { prose: true });
  const engine = Engine.open(demoCfg, { embedder: hashEmbedder(), save: false });
  const data = buildViewerData(engine, { demo: true, model: demoCfg.embedModel });
  const repeatsReport = await runRepeats(engine, { embedder: hashEmbedder() });
  // In UTC, so the demo's profile is the same everywhere.
  const profileReport = runProfile(engine, { timeZone: 'UTC', repeats: repeatsReport, notTyped: templatedPrompts(engine) });
  return { engine, data, buffers: buffersOf(data), repeats: repeatsView(repeatsReport, engine, data), profile: profileView(profileReport, engine), version };
}

export async function startServer(cfg: Config, opts: ServerOptions = {}): Promise<RunningServer> {
  const say = (line: string) => {
    if (!opts.quiet) console.log(line);
  };
  // A version names one loaded copy. It differs across restarts too, since the data may have.
  const born = Date.now().toString(36);
  let loads = 0;
  const nextVersion = () => `${born}.${++loads}`;

  // Taken before loading, so a write that lands during the load still counts as a change.
  const stamp = storeStamp(cfg);
  const first = opts.demo ? await loadDemo(nextVersion()) : loadStore(cfg, nextVersion);
  let live: Loaded | null = first;

  const devOrigins = opts.devOrigins ?? ['http://127.0.0.1:4320', 'http://localhost:4320'];
  let handle: ReturnType<typeof createHandler> | null = null;
  const server = http.createServer((req, res) => void handle?.(req, res));
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', (err: NodeJS.ErrnoException) => reject(new Error(err.code === 'EADDRINUSE' ? `Port ${cfg.port} is already in use. Set LOCI_PORT to another port.` : 'Could not start the server')));
      server.listen(cfg.port, '127.0.0.1', resolve);
    });
  } catch (err) {
    first.engine.close();
    throw err;
  }
  // Port 0 asks the system for a free one, so read back what was actually bound.
  const port = (server.address() as AddressInfo).port;
  handle = createHandler(() => live, port, { ...opts, devOrigins });
  const url = `http://127.0.0.1:${port}`;
  say(`loci: viewing ${first.engine.n} chunks${opts.demo ? ' (demo data)' : ''} at ${url}`);
  if (!fs.existsSync(path.join(DIST, 'index.html'))) say('loci: the viewer is not built yet. Run `npm run build` first.');

  let timer: NodeJS.Timeout | null = null;
  if (opts.watch ?? !opts.demo) {
    const settleMs = opts.settleMs ?? SETTLE_MS;
    const corpus = new Settle(stamp.corpus, settleMs);
    const reports = new Settle(stamp.reports, settleMs);
    let lastTry = Date.now();
    let lastProblem = '';
    const look = () => {
      const now = Date.now();
      const seen = storeStamp(cfg);
      if (corpus.due(seen.corpus, now) || (live === null && now - lastTry >= RETRY_MS)) {
        lastTry = now;
        // Accepted before loading: a write that lands during the load shows up at the next look.
        corpus.accept(seen.corpus);
        reports.accept(seen.reports);
        const old = live;
        try {
          const next = loadStore(cfg, nextVersion, old);
          live = next;
          lastProblem = '';
          say(next.version === old?.version ? 'loci: the store was touched but holds the same chunks' : `loci: the store changed, now viewing ${next.engine.n} chunks`);
        } catch (err) {
          // What is on disk no longer matches what is in memory, so stop answering from memory.
          live = null;
          const problem = err instanceof Error ? err.message : 'unknown error';
          if (problem !== lastProblem) say(`loci: the store changed and cannot be loaded yet (${problem})`);
          lastProblem = problem;
        }
        old?.engine.close();
      } else if (live && reports.due(seen.reports, now)) {
        // Same particles, so the same version: a page that is open stays valid.
        reports.accept(seen.reports);
        live = { ...live, ...savedReports(cfg, live.engine, live.data) };
        say('loci: repeats and profile reports read again');
      }
    };
    timer = setInterval(() => {
      try {
        look();
      } catch {
        // A failed look must never stop the server. The next one tries again.
      }
    }, opts.pollMs ?? POLL_MS);
    timer.unref();
  }

  return {
    port,
    url,
    close: () =>
      new Promise<void>((resolve) => {
        if (timer) clearInterval(timer);
        server.close(() => {
          live?.engine.close();
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
