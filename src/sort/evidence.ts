import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { stripWrappers } from '../ingest/parse.ts';
import { walkJsonl } from '../ingest/run.ts';
import { commandRefs } from './command.ts';
import type { Ref } from './command.ts';
import { absolute, reposIn } from './place.ts';
import type { Disk } from './place.ts';

/**
 * Reads the tool calls of the stored sessions back out of the raw transcripts.
 *
 * The store keeps only what was said. Where the work went is in the tool calls the parser drops:
 * the file an edit wrote, the folder a command ran in. This reader collects, per session, when
 * each prompt was typed and which paths each tool call touched. It never returns conversation
 * text, and nothing it returns is written anywhere by this module.
 */

export interface RawEvent {
  /** Milliseconds since the epoch. */
  ts: number;
  refs: Ref[];
  /** Repositories named in the call, as `owner/name`. */
  repos: string[];
}

export interface RawSession {
  /** The folder the session was started in, as the transcript records it. */
  launch: string | null;
  /** When each typed prompt was sent, oldest first, whether or not it was long enough to store. */
  prompts: number[];
  events: RawEvent[];
}

interface RawLine {
  type?: string;
  uuid?: string;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  origin?: { kind?: string };
  message?: { content?: unknown };
}

interface ToolUse {
  type?: string;
  id?: unknown;
  name?: unknown;
  input?: Record<string, unknown>;
}

const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const READS = new Set(['Read', 'NotebookRead']);
const SEARCHES = new Set(['Glob', 'Grep', 'LS']);
const INTERRUPT_RE = /^\[Request interrupted/;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const b of content as { type?: string; text?: unknown }[]) if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
  return parts.join('\n\n');
}

/** The same test the ingest parser uses for "the person typed this". */
function isTypedPrompt(o: RawLine): boolean {
  if (o.isSidechain || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) return false;
  if (o.origin?.kind !== undefined && o.origin.kind !== 'human') return false;
  const text = stripWrappers(textOf(o.message?.content));
  return text.length > 0 && !INTERRUPT_RE.test(text);
}

/** The paths and repositories one tool call touched. */
export function toolRefs(tool: ToolUse, cwd: string | null, home: string, disk: Disk): { refs: Ref[]; repos: string[] } {
  const name = typeof tool.name === 'string' ? tool.name : '';
  const input = tool.input && typeof tool.input === 'object' ? tool.input : {};
  const one = (raw: unknown, how: Ref['how']): Ref[] => {
    const abs = absolute(raw, cwd, home);
    return abs ? [{ path: abs, how }] : [];
  };
  if (WRITES.has(name)) return { refs: one(input.file_path ?? input.notebook_path, 'w'), repos: [] };
  if (READS.has(name)) return { refs: one(input.file_path ?? input.notebook_path, 'r'), repos: [] };
  if (SEARCHES.has(name)) {
    // A search with no path looks in the folder the session is in, which says as little as a
    // command that merely ran there.
    return { refs: typeof input.path === 'string' && input.path !== '' ? one(input.path, 'r') : cwd ? [{ path: path.normalize(cwd), how: 'c' }] : [], repos: [] };
  }
  if (name === 'Bash') {
    const command = typeof input.command === 'string' ? input.command : '';
    return { refs: commandRefs(command, cwd, home, disk), repos: reposIn(command.slice(0, 8000)) };
  }
  // Any other tool: only a repository address in what it was given says anything.
  try {
    return { refs: [], repos: reposIn(JSON.stringify(input).slice(0, 4000)) };
  } catch {
    return { refs: [], repos: [] };
  }
}

export interface ReadOptions {
  onProgress?: (done: number, total: number) => void;
}

export async function readEvidence(source: string, wanted: ReadonlySet<string>, home: string, disk: Disk, opts: ReadOptions = {}): Promise<Map<string, RawSession>> {
  interface Building {
    launch: string | null;
    launchTs: number;
    prompts: Map<string, number>;
    events: Map<string, RawEvent>;
  }
  const building = new Map<string, Building>();
  const get = (id: string): Building => {
    let b = building.get(id);
    if (!b) building.set(id, (b = { launch: null, launchTs: Infinity, prompts: new Map(), events: new Map() }));
    return b;
  };

  const files = [...walkJsonl(source)];
  let done = 0;
  for (const file of files) {
    done++;
    opts.onProgress?.(done, files.length);
    const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.length === 0) continue;
      const isTool = line.includes('"tool_use"') && line.includes('"type":"assistant"');
      // Tool results are most of the bytes on disk and never matter here.
      const isPrompt = !isTool && line.includes('"type":"user"') && !line.includes('"sourceToolAssistantUUID":');
      if (!isTool && !isPrompt) continue;
      let o: RawLine;
      try {
        o = JSON.parse(line) as RawLine;
      } catch {
        continue;
      }
      if (!o || typeof o.sessionId !== 'string' || !wanted.has(o.sessionId) || typeof o.uuid !== 'string') continue;
      const ts = Date.parse(o.timestamp ?? '');
      if (!Number.isFinite(ts)) continue;
      const b = get(o.sessionId);
      const cwd = typeof o.cwd === 'string' && path.isAbsolute(o.cwd) ? o.cwd : null;
      if (cwd && !o.isSidechain && ts < b.launchTs) [b.launch, b.launchTs] = [cwd, ts];

      if (o.type === 'user') {
        if (isTypedPrompt(o) && !b.prompts.has(o.uuid)) b.prompts.set(o.uuid, ts);
        continue;
      }
      if (o.type !== 'assistant' || !Array.isArray(o.message?.content)) continue;
      (o.message.content as ToolUse[]).forEach((item, k) => {
        if (!item || item.type !== 'tool_use') return;
        // The same call appears again in the transcript of a resumed session: count it once.
        const id = typeof item.id === 'string' ? item.id : `${o.uuid}:${k}`;
        if (b.events.has(id)) return;
        const { refs, repos } = toolRefs(item, cwd, home, disk);
        b.events.set(id, { ts, refs, repos });
      });
    }
  }

  const out = new Map<string, RawSession>();
  for (const [id, b] of building) {
    out.set(id, {
      launch: b.launch,
      prompts: [...b.prompts.values()].sort((x, y) => x - y),
      events: [...b.events.values()].filter((e) => e.refs.length > 0 || e.repos.length > 0).sort((x, y) => x.ts - y.ts),
    });
  }
  return out;
}
