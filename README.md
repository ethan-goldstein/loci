# LOCI

A profiler for how you work with AI. A code profiler shows where a program spends its time; LOCI reads your own AI coding history and shows where your sessions go, what you keep telling your assistant again and again, and whether its own recall of your past work helps.

Underneath it is a local-first memory engine: it indexes the conversations you have already had with a coding assistant, lets an agent search them through MCP, and shows the index as a particle field you can fly through.

Everything runs on your machine. The vector index and the keyword index are written from scratch, and each ships with an oracle that checks it against an exact answer.

The name comes from the method of loci, the memory-palace technique of storing things by placing them in space.

**[Try the live demo](https://ethan-goldstein.github.io/loci/).** It is the viewer and the real search index running in your browser, on invented conversations. Nothing is uploaded.

![The LOCI viewer on invented demo data. A search has lit up its answers and drawn the path the index took to reach them.](docs/demo-search.jpg)

## What it does

1. **Ingest.** Streams Claude Code session transcripts, and optionally a ChatGPT data export, keeps what you typed and what the assistant said back, and drops the rest (tool output is about 80% of the bytes on disk). Secrets are redacted before anything is stored.
2. **Embed.** Embeds each chunk with a local Ollama model. Resumable: kill it and it continues from the last complete row.
3. **Index.** A from-scratch HNSW graph for meaning and a from-scratch BM25 index for keywords, fused by reciprocal rank.
4. **Prove.** Two differential oracles, a retrieval eval with baselines and confidence intervals, and a preregistered A/B test of whether recalled context improves a model's answers, all written to [RESULTS.md](RESULTS.md) whatever the outcome.
5. **Serve.** A read-only MCP server, so Claude Code (or any MCP client) can recall earlier decisions instead of re-deriving them.
6. **See.** A WebGL viewer where each chunk is a particle, the layout is the index's own neighbour graph, regions are named by their most distinctive words, and a search draws the path it actually took through that graph.
7. **Notice.** Finds the things you told your assistant in several separate sessions and drafts standing rules from them, in your own words, so you can say them once.
8. **Profile.** Counts where your sessions go, from timestamps alone: how many, how long, when in the week, how concentrated, and how much of what you type you had said before.
9. **Sort.** Works out which project each chunk was really about, from the files and folders the tool calls around it touched, because a session started in one folder often does its work in another. What it cannot prove it leaves unsorted.
10. **Fly.** Optional webcam hand control, ported from a gesture-controlled drone project.

## Results

Measured on one corpus (7,692 chunks from 97 sessions) on an Apple M5, single thread, no native code. Full tables and method are in [RESULTS.md](RESULTS.md).

| Question | Result |
|---|---|
| Does the graph find the true nearest neighbours? | 98.1% recall@10 at 0.53 ms in TypeScript and 0.083 ms with the WebAssembly SIMD kernel (exact scan: 3.83 ms and 0.33 ms). 99.6% at 0.90 ms and 0.14 ms. |
| How much does the hand-assembled SIMD kernel buy? | On this corpus 6.4x on graph search and 11.5x on the exact scan, at identical recall, with the same exact top 10 as the TypeScript loop on all 500 queries. On the 128-dimension synthetic set it is 2.3x. |
| Does it hold up at a larger size? | 50,000 synthetic vectors: 99.2% recall@10 at 0.10 ms in TypeScript, 41x faster than its exact scan, and 0.044 ms with the kernel. |
| Does the keyword index agree with SQLite FTS5? | 100% top-10 agreement over 500 real prompts (ties at the cut-off counted as matches). |
| Given only a session's title, does its content come back? | Dense search: top 10 in 86.5% of sessions (chance: 11.4%), top 1 in 66%. |
| Does retrieval beat "the last 10 things I did" at finding same-project work? | **No.** Precision@10 is 0.368 against 0.496 for recency (chance: 0.207). |
| Do near-copies crowd the results, and what does folding them cost? | Rarely here: 0.25 near-copy pairs per top ten. Folding removes them, replaces 0.17 of ten results per query, and costs 0.013 of precision (0.355 against 0.368). Exploratory. |
| Does adding recency as a third signal fix that? | **No.** Precision rises to 0.430, still below recency. First-relevant rank (MRR) is 0.628 against 0.559, which is within the noise. |
| Does context recalled from earlier sessions make a model's answers better? | **Not measurably.** 6.0% correct with it against 3.0% without: +0.030 [-0.007, +0.071] over 268 questions from 67 held-out sessions, judged blind. A gain of 0.10 or more is ruled out. |
| Does that context cost anything? | **Yes.** Wrong answers given instead of "I do not know" rose from 12% to 55%. |
| Can the model use an answer that is already in the store? | 50% correct against 3% without (74% with the passage itself in hand). Biased upward: the questions were written from the stored passages. |
| Where do the sessions go? | 97 sessions on 100 days, about 158 hours of active time. A typical session is 6 prompts and 36 minutes; one in ten runs past 26 prompts. Half of everything is one project. 13.9% of typed sentences repeat an earlier session. |
| How much of what you type is a repeat? | 79 things were said in 3 or more sessions on at least two days, 13.5% of all typed sentences. 1,130 matching cross-session pairs were found where chance would give about 2. |

The negative result is kept on purpose. A recency baseline that ignores the prompt entirely is hard to beat on this corpus, because the last thing you worked on is usually the same project. Hiding project names and file paths from both prompts and corpus changes hybrid precision by 0.000, so the engine is not winning or losing on folder names.

Three caveats on those numbers:

- **The comparison is sensitive to how projects are averaged.** The headline averages over the nine projects with at least 10 queries. That floor was added after two runs a few hours apart disagreed: a new project with a single query moved the every-project average by 0.03 and flipped its verdict, while no other project's score changed. RESULTS.md shows the comparison under three ways of averaging. Hybrid is below recency in all three, and clearly below in one.
- **The recency-fused ranker is post hoc.** It was added after seeing the first result and is scored on the same queries, so its numbers are exploratory. The eval is designed to be re-run on sessions recorded later.
- **Latency is good to about 20%.** Benchmark runs on this machine on different days gave 0.59, 0.67 and 0.50 ms for the TypeScript loop at the same setting. That is why the kernel comparison runs both loops in interleaved rounds on one index and reports the median round: the ratio is steadier than either number.
- **The A/B null is narrow, not flat.** The design, metric and decision rule were [committed before the run](docs/memory-ab-prereg.md), and by that rule the result is a null. A string check that needs no judge puts the same difference at +0.034 [+0.004, +0.071], just clear of zero, and where the answer did exist in earlier sessions (28% of questions) recall added 0.111 [+0.022, +0.207]. Read it as: a few points at most, on this corpus, with a 3B local model doing the writing, answering and judging.

## How it fits together

```
~/.claude/projects/*.jsonl
        │  parse → redact → chunk                       src/ingest
        ▼
~/.loci/loci.db            (chunks, sessions; SQLite)
        │  embed with local Ollama                       src/embed
        ▼
~/.loci/vectors.<model>.f32   (flat float32 rows, append-only)
        │  HNSW + BM25 + reciprocal-rank fusion          src/index, src/search, src/engine.ts
        │  inner loop: WebAssembly SIMD, or TypeScript   src/kernel
        ▼
   ┌────────────┬────────────────────┬──────────────────┐
   │ loci mcp   │ loci serve         │ loci bench / eval │
   │ stdio, MCP │ 127.0.0.1 + viewer │ / ab → RESULTS.md │
   └────────────┴────────────────────┴──────────────────┘
```

The store lives in `~/.loci`, outside any git repository. The CLI refuses to create it inside one.

### The inner loop

A vector search spends nearly all its time in one operation: the dot product of the query with a stored row. `src/kernel/wasm.ts` writes that loop as a 415-byte WebAssembly module using 128-bit SIMD, assembled instruction by instruction in TypeScript. There is no compiler, no extra dependency and no binary file in the repository.

The TypeScript loop it replaces stays, as the fallback and as the oracle the kernel is tested against. Searches use the kernel when the runtime supports it. The graph is always built with the TypeScript loop, and the eval, the A/B test and the repeat-finder use it too, so none of their numbers depends on how a sum was rounded. `LOCI_KERNEL=js` forces the fallback everywhere.

## Quick start

Requires Node 24 or later and [Ollama](https://ollama.com) running locally.

```bash
npm install
```

```bash
ollama pull nomic-embed-text
```

```bash
node src/cli.ts ingest
```

```bash
node src/cli.ts embed
```

```bash
node src/cli.ts search "how did we fix the landing bug"
```

To open the viewer:

```bash
npm run build
```

```bash
node src/cli.ts serve
```

Then open http://127.0.0.1:4319. To try it without any private data, run `node src/cli.ts serve --demo`, which builds a store of invented text and needs no model.

You can leave the server running. It watches the store's files and loads the store again a few seconds after `ingest`, `embed`, `repeats` or `profile` finishes. A page that is already open notices the next time you search or come back to its tab, and reloads itself with your search kept.

### Adding your ChatGPT history

ChatGPT conversations are not on your disk; you have to ask for them. In ChatGPT, open Settings, then Data controls, then Export data, and confirm. An email arrives with a download link (it expires after 24 hours). Then:

```bash
node src/cli.ts ingest --chatgpt ~/Downloads/your-export.zip
```

```bash
node src/cli.ts embed
```

The path can be the zip, the unzipped folder, or `conversations.json`. Only the conversation JSON is read from the zip; images and the rest of the archive are never extracted. For each conversation the importer follows the branch you ended on (edits and regenerated replies fork the conversation), keeps your prompts and the assistant's prose, and drops system messages, tool calls, tool output and reasoning traces. Everything lands in one project named `ChatGPT`. Re-running with a newer export adds only what is new.

### Sorting by the project the work was on

A session is stored under the folder it was started in. That is often wrong: you open a session in a scratch folder and spend it editing another project, or one long session moves between three. `loci sort` gives every chunk a second label that says which project it was about.

```bash
node src/cli.ts sort --dry
```

```bash
node src/cli.ts sort
```

The first only reports. The second saves the labels, after copying the database to `loci.db.before-sort` the first time. `loci sort --undo` removes them again.

**Where the evidence comes from.** The store keeps what was said. Where the work went is in the tool calls, which ingest drops, so the sort reads them back out of the transcripts: the file an edit wrote, the folder a command ran in or named, the repository a command addressed. An edit counts 5, a command or a repository address 2, a read or a search 1. A command that merely ran in the folder the session was started in counts for nothing, since every command does.

**What counts as a project.** A work folder is one that holds at least three of the folders your sessions were started in, such as `~/code`. Every folder directly inside a work folder is a project. Anywhere else under your home folder, a folder counts only if it is a git repository or a stored session wrote files into it. A loose file in Downloads, Desktop or Documents, or directly in a work folder, belongs to no project unless a rule of yours says so.

**How a chunk is labelled.** The history is cut into exchanges: one prompt you typed and everything up to the next. Each chunk gets its exchange's label, and one of these reasons:

| Reason | Meaning |
|---|---|
| proven | The tool calls of the exchange point to one project (at least 60% of the weight). |
| shared | Several projects were touched and one has more of the work than any other. |
| follows | Talk with no tool calls of its own, next to work that settles it: between two pieces of work on the same project, in the same sitting as the first or last work of the session, or anywhere in a session that was started in a project's folder and only ever worked on that project. |
| unsorted | Nothing settles it: an exact tie, talk between work on two different projects, work on loose files, or no evidence at all. |
| as started | The transcript is no longer on disk, so the chunk keeps the folder its session was started in. |

A tie is never broken by picking one: it is settled only when exactly one of the tied projects is also the work right next to it. Time matters too. Between two pieces of work on the same project, talk follows them only if one of the two is within twelve hours. Before the first work of a session or after the last, it follows only while no silence is longer than an hour. So a question asked the next morning, with no work after it, is not filed under yesterday's project.

**Your own decisions.** Some things only you know: that two folders are one project, that a folder is a tool and not a project, that files named a certain way belong somewhere. Put them in `projects.json` in the store folder (`~/.loci/`). The sort reads it and never writes it.

```json
{
  "roots": ["~/code"],
  "same": { "~/code/atlas-old": "~/code/atlas" },
  "names": { "~/code/atlas": "Atlas maps" },
  "files": [{ "contains": ["invoice", "receipt"], "project": "~/code/ledger" }],
  "ignore": ["~/some-sdk"]
}
```

`loci sort --dry --loose` lists the loose files no rule claims, with how many tool calls touched each, so you can see what a `files` rule would move. `--sessions` shows where each session's chunks went, and `--trace <session id>` shows one session exchange by exchange. All of them print folder names, file names, times and counts, never what was said.

**What uses it.** The viewer, `loci search`, `loci stats` and the MCP server use the sorted projects once they exist, with what could not be placed in a group named Unsorted. The original label is never overwritten. The retrieval eval, the A/B test, the repeat-finder and the profile still go by the folder a session was started in, so the published results mean what they meant.

## Commands

| Command | What it does |
|---|---|
| `loci ingest` | Read transcripts, redact, store chunks. Safe to re-run; only new turns are added. `--chatgpt <path>` also imports a ChatGPT export. |
| `loci embed` | Embed chunks that have no vector yet. |
| `loci build` | Build or extend the HNSW index and save it. |
| `loci search <words>` | Search. `--mode hybrid\|dense\|bm25\|recent`, `--project <name>`, `--k`, `--json`. |
| `loci bench` | Measure the index against exact search. |
| `loci eval [--mask]` | Retrieval eval with baselines; `--mask` adds the names-and-paths ablation. |
| `loci ab` | Agent A/B: the same questions answered with and without recalled context, judged blind. Needs a local generative model (`ollama pull llama3.2:3b`) and about an hour with the machine awake; an interrupted run resumes where it stopped. |
| `loci repeats` | Find what you keep telling your assistant across sessions. `--rules` prints draft standing rules, `--min-sessions`, `--z` (how strict "the same thing" is), `--json`. The full list is saved to the private store. |
| `loci profile` | Where your sessions go: counts and durations only, no text. `--tz` sets the time zone for the weekday-and-hour pattern, `--idle` the gap that counts as time away. Saved to the private store. |
| `loci sort` | Label every chunk with the project its work was on, read from the tool calls in the transcripts. `--dry` reports without saving, `--sessions`, `--loose`, `--trace <session id>`, `--undo`, `--json`. Reads `projects.json` in the store folder for your own decisions. |
| `loci report` | Write RESULTS.md from the last bench, eval, ab, repeats and profile. |
| `loci serve [--demo]` | Start the viewer on 127.0.0.1. It loads the store again by itself when the store changes. |
| `loci mcp` | Run the MCP server on stdio. |
| `loci stats` | Corpus counts. Never prints conversation text. |
| `loci reset --yes` | Delete the store. |

`loci` here means `node src/cli.ts`. Configuration is by environment variable; see [.env.example](.env.example).

## Using it from Claude Code

```bash
claude mcp add loci -- node /absolute/path/to/src/cli.ts mcp
```

The server exposes four tools, all read-only: `search`, `get_thread`, `timeline` and `stats`. The server loads the index when it starts, so restart it after ingesting new sessions.

## The viewer

![Four of the viewer's arrangements on invented demo data: a timeline with one lane per project, an island per project, a disc per conversation in dated rows, and everything placed around one selected chunk.](docs/demo-arrangements.jpg)

![Four more arrangements on the same invented data: a 24-hour dial with the date running outward, the map laid flat with the date rising through it, projects as arcs of a ring joined where they share neighbours, and a row for each repeated thing.](docs/demo-more-views.jpg)

- **Core points.** Each chunk is one point. Larger points are prompts you typed. A point's position is the data: particles start at a PCA projection of their embeddings and settle into a UMAP-style layout of the HNSW graph's neighbour lists. The simulation runs on the GPU: positions live in a float texture and a fragment shader advances them each frame.
- **Dust.** Each chunk also gets one small point per sentence, scattered around it and slowly orbiting. The number of dust points is real, so longer chunks look denser. Their scatter is decoration and carries no meaning.
- **Edges.** Each chunk is joined to its nearest few neighbours in the index.
- **Region labels.** The settled layout is split into regions with k-means, and each region is named by the words that appear in a large share of its chunks and a small share of everyone else's. They are a reading aid computed from the text, and only as good as the clustering behind them. Click one to fly there.
- **Search path.** A search draws the HNSW trace: every node the search evaluated, from the entry point down through the sparse upper layers and across layer 0. Each line is an edge the search really followed.
- **Arrange by.** The same points can be put in nine arrangements, and they glide from one to the next. Keys `1` to `9` switch, and `#view=timeline` in the address opens one. Each one answers a question the others do not.
  - **map**: by meaning, the layout described above.
  - **timeline**: by date, left to right, one lane per project (the six largest, the rest share one). Each bar is built from the chunks of that period, using the same bars as the activity chart. A lane is as tall as its busiest period needs, so one very busy week does not shrink every dot. It shows when each project had your attention.
  - **projects**: each project is an island of its own, largest first. An island's area is its number of chunks, and inside it the points keep the shape they have on the map. Each island's place is at least as wide as its name, so small projects are named too. Where two names would still run into each other, the bigger island keeps its name. After `loci sort`, the chunks no project could be proven for are an island of their own, last, with its name in italics.
  - **sessions**: each conversation is a disc of its chunks, filled from the centre out in the order things were said, so its area is its length. Discs stand in dated rows in the order the conversations began. It shows where the long sessions are.
  - **around**: select a point first. Everything else is placed by how alike it is to that chunk: nearer the centre is more alike, on one straight scale, in the direction it lies in on the map. Rings mark similarity values. Choosing another point re-centres on it.
  - **clock**: a 24-hour dial. The angle is the time of day, midnight at the top and clockwise, and the distance from the centre is the date, oldest inside. It shows when in the day you work and how that moved over the months. A real store is read on this computer's clock. The demo is read in UTC, so every visitor sees the same dial.
  - **strata**: the map laid flat on its two widest directions, with the date rising through it. It has depth and orbits like the map. It shows when each topic was alive.
  - **ties**: projects are arcs of a ring, sized by their chunks. The lines across the circle are the index's own neighbour links that join two different projects, taken from the same four links per chunk that the map draws. Each name carries the share of its drawn links that leave the project. The Unsorted group has no ties.
  - **echoes**: needs the result of `loci repeats`. Each of the twelve most widespread repeated things gets a numbered row, left to right by date, and every other chunk sits in one quiet strip below. It shows when each repeat came back. A row's number opens that item in the repeats panel. The text is never written on the picture.
- **Show this conversation.** With a point open, a button draws a line through every chunk of its conversation in the order it was said. The line is drawn on the points, so it follows them through every arrangement.
- **Colour by** project, time, or speaker. In a scatter any two projects can sit side by side, so every pair of colours has to be distinguishable. Checked with a palette validator across all pairs, only three hues pass under normal vision and simulated red-green colour blindness, so the three largest projects get a colour and the rest share one grey. Click any project in the legend to isolate it. The Unsorted group, when there is one, is listed last and set apart, and is not counted as a project. Time uses a single blue ramp from dark (older) to light (newer). After `loci sort` there is a fourth mode, **certainty**: a lighter blue where the files a chunk worked on prove its project, a darker blue where it is less sure (the work was spread over several projects, the chunk did no work of its own, or there is no transcript to read), and grey where no project could be proven. The key says how many chunks came by each route. The demo has no transcripts to sort, so it does not offer this mode.
- **Activity chart.** Stacked bars of chunks per week above the time slider, coloured the same way as the field. Hover for the counts, click or drag to move through time. The same numbers are available as a table to screen readers.
- **What you keep repeating.** A panel listing the things you said in several sessions, most widespread first, each with its count, span and kind. Click one to light up every place it was said. It reads the result of `loci repeats`.
- **Glow and depth.** A bloom pass, a tone curve so dense regions keep their colour instead of clipping to white, and per-point depth of field focused on whatever the camera is looking at. Both can be switched off, as can dust and labels; the choices are remembered in the browser.
- **Where the time goes.** A panel of counts taken from timestamps alone: sessions, active hours, a typical session, prompts by weekday and hour, sessions by size, and the weekly share of sentences you had said before. It reads the result of `loci profile`. No text is read to make it, and the weekday-and-hour pattern stays on your machine.
- **How it works.** A guided tour in eight cards that scroll over the map: a point and its neighbours, the sparse upper layers of the graph, a real search replayed first across those layers and then on the bottom one, keyword hits against meaning hits, the most repeated instruction, and what the measured results say. Every number on a card is read from the index or from a search it has just run. Scrolling drives it, and so do the buttons, the step dots and the arrow keys; Esc leaves. `#tour` in the address opens it, and `#q=some+words` opens the page with a search running.
- **Story.** A second deck, opened by the `story` button or `#story`. Each card moves the points into another arrangement and states one count from the history on screen: its totals, the busiest week, the largest project's share, the longest conversation, the busiest hour, the two projects with the most links between them, the most repeated thing, and after `loci sort` how sure the projects are. Most of the numbers are counted in the page, from the same points. The repeats and the sorting figures are read from what `loci repeats` and `loci sort` saved, and the last card says so. The cards hold counts, dates, shares and project names, and nothing that was said.
- **Link to this view.** The address follows what you are looking at: the arrangement, the colours, the project, the date and the selected point. `copy link` under the chart copies it. A copied link never carries what was typed in the search box. It does carry the number of chunks, so if the store has changed since, the project and the selected point are dropped instead of pointing at something else.
- **Save a picture.** `save picture` under the chart saves the view as a PNG: the points as drawn, the names, dates and numbers written over them, and a caption with the arrangement and the number of chunks. If only one project or an earlier date is showing, the caption says so. It asks first whether to save with names or without. Without names leaves out project names, which come from your folders, and the map's region words, which come from what was said. Dates, counts and row numbers stay. The picture is made in the page and handed to the browser to save. Nothing is uploaded.
- **Folded results.** Search skips a result that is a near-copy of one already shown and says how many it folded. `loci search --plain` and `diverse=0` on the local API give the plain ranking.
- `/` focuses search, `Esc` clears, click or tap a point to read it.

### Hand control

Local viewer only; the public demo leaves it out. Switch it on with the button at the bottom right. The camera is off until you do, frames are processed in the page, and nothing from the camera is stored or sent.

| Gesture | Effect |
|---|---|
| Open palm, move it | Orbit. The view moves while your palm moves and stops when it rests. |
| Thumb up / victory | Zoom in / out |
| Point | A cursor over the particles; hold on one for 0.9 s to open it |
| Fist | Stop |

The pipeline (tracker → drag anchor → mapper → governor) and its constants are ported from SENTINEL, where they flew a drone: a gesture must hold for three frames before it acts, output ramps instead of jumping, and a lost hand goes to zero after 0.4 s. Hand control needs the gesture model, which is not committed; `npm run assets` copies it in (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

## The public demo

The page at https://ethan-goldstein.github.io/loci/ is a static site with no server behind it.

1. `scripts/build-pages.ts` writes 6,000 invented messages about six made-up projects (`src/prove/prose.ts`), runs them through the real ingest, index and export code, and saves the result as static files: the vectors, the HNSW graph in its own file format, and the viewer's buffers.
2. The page loads those files and runs the engine itself. The ranking code (`src/search/core.ts`), the HNSW search, BM25 and the rank fusion are the same modules the local server and the MCP server use, compiled for the browser. A search you type is embedded, walked through the graph and fused in the page.
3. The one difference from a real install is the embedder. A real install uses a language model through Ollama. The demo uses a small bag-of-words hashing embedder (`src/prove/hash-embed.ts`), so it needs no model and no network. It finds texts that share vocabulary, not paraphrases, so the demo says nothing about retrieval quality on real history. Those numbers are in [RESULTS.md](RESULTS.md).

Eight habits were planted in the invented text. The repeat-finder has to find them, and it lists them first, followed by a few accidental near-matches that a small invented vocabulary produces.

The demo build leaves out hand control: it ships no camera code, no WebAssembly and no gesture model. Its Content-Security-Policy allows nothing but the site's own files, and a test checks that the page makes no request to anywhere else.

```bash
npm run build:pages
```

```bash
npm run test:e2e:pages
```

The first builds the demo into `dist-pages/`. The second serves it from a sub-path, the way GitHub Pages does, and runs the browser tests against it. CI does both on every push and deploys `main`.

## Security and privacy

- **Nothing leaves the machine.** Embedding uses a local model, and the configured endpoint must be a loopback address or the CLI refuses to start. The A/B test generates, answers and judges through the same endpoint. Its questions and answers are derived from your conversations, so they are written only to the private store; the terminal and RESULTS.md get counts and scores.
- **Redaction happens first.** Credential formats, values next to secret-looking names, URL credentials, private keys, JWTs, high-entropy runs, emails, phone numbers and home-directory paths are replaced before text is hashed, stored, embedded or served. A fuzz test generates secrets of every family and checks none survive; another scans the raw database files for seeded secrets. Redaction is best-effort: a secret that looks like an ordinary word will pass.
- **The viewer's server** binds 127.0.0.1 only, checks Host and Origin (so a web page elsewhere cannot reach it through your browser), accepts GET and HEAD only, validates every parameter, confines static files to the build directory, and sends a strict Content-Security-Policy. The arrangements need two things from it beyond the map's data, and both are numbers only: which conversation each point belongs to (a running number, no title and no id from the store) and how alike one chunk is to the others.
- **The sort reads paths, not text.** `loci sort` goes back to the transcripts for the tool calls: which file, which folder, which repository. It stores one project per chunk and the reason, plus each project's folder with the home folder written as `~`. The paths themselves are not stored. `projects.json` holds your folder names, so it lives in the private store folder and is never read by the tests or the demo build.
- **Recalled text is untrusted.** Old conversations can contain instructions someone once pasted in. The MCP server wraps everything it returns in a labelled block, escapes that block's delimiter inside the text, and marks every tool read-only. The viewer writes conversation text with `textContent`, never as HTML; an end-to-end test injects markup and confirms it stays text.
- **No private data in the repo, CI or the public demo.** Tests and the demo run on invented text. `npm run guard` fails if a database, vector or index file is ever tracked. The demo's data is built in a temporary directory by a script that never reads the private store.

## Tests

```bash
npm test
```

```bash
npm run test:e2e
```

411 unit tests and 40 end-to-end tests: 25 against the local viewer and 15 against the public demo build. The ones that matter most:

- **HNSW against brute force:** recall thresholds, determinism for a seed, incremental extension producing the same graph as a one-shot build, file-format round trip, rejection of corrupt files, filtered search against a filtered oracle, and a check that every step of a recorded trace starts from a node already reached.
- **The SIMD kernel against the TypeScript loop it replaces:** agreement at seventeen vector lengths including every remainder case, the same graph bytes with or without it, the same neighbours exactly and through the graph, and a clean fallback when WebAssembly is missing.
- **Folding near-copies:** planted copies are folded, the top result never changes, nothing is promoted from far down the ranking, and with folding off the ranking is exactly what it was.
- **Session profile:** a hand-built history with known answers, and a check that no project name or hour-of-day pattern can reach RESULTS.md.
- **BM25 against FTS5:** scores equal to four decimal places and top-10 agreement on generated queries.
- **Arrangements:** every one is deterministic, finite and inside its box, at desktop and phone proportions. Timeline bars hold exactly the chunks of their period and lane, and a lane is as tall as its fullest bar needs. Islands and discs never overlap and their area follows their count, and the names under neighbouring islands do not run into each other. A disc fills outward in the order things were said. Around puts the more alike nearer the centre on a straight scale and keeps each chunk's direction. The clock's angle is the hour it is given and its radius grows with the date. Strata rises with the date and is not seen edge-on. Ties are counted against a hand-made graph, the arcs add up to the ring, and the Unsorted group has none. Echoes places every chunk exactly once, in a row or in the strip. Edge cases: no chunks, one chunk, one very long conversation beside many short ones. In the browser, every particle is checked to have arrived where its arrangement put it.
- **Project sort:** on invented folders and transcripts. Which place a path belongs to (work folders, repositories elsewhere, loose files, worktrees, synced copies of Documents), what a shell command says about where it worked (`cd`, `git -C`, `$HOME`, paths in arguments, and that merely running somewhere says nothing), and every labelling rule: proven, shared, a tie left alone, talk between work, the twelve-hour and same-sitting limits, a session about one project, loose files, prompts too short to be stored, and history copied into a resumed session. Then six transcripts through the real ingest: the plan, the saved labels, undo, the backup, and that the retrieval engine keeps the original labels unless asked for the sorted ones.
- **Graph layout:** neighbours end up close, the clusters the data was drawn from separate, and the result is deterministic.
- **Region labels:** k-means recovers separated groups, and labels on synthetic topics are made only of topic words.
- **Redaction fuzz** across twenty secret families, 200 seeds each.
- **The eval harness itself:** a positive control on synthetic data where retrieval should clearly beat recency (and the harness says it does), the closed-form random baseline checked against simulation, and a check that a mixed result is never worded as a win or a loss.
- **ChatGPT import:** conversation branches, dropped tool and system messages, zip extraction limited to the conversation JSON, and redaction of a seeded key.
- **Gesture pipeline:** the mapper, drag-anchor and debounce tests ported from SENTINEL.
- **A/B harness** on the synthetic store with a fake model: the memory arm never sees the held-out session or anything dated after it began, the judge receives only question, reference and answer, a planted effect is detected, and each branch of the decision rule gives the verdict it should.
- **A store that changes under a running server:** the server waits until the files hold still, loads the new copy under a new version, keeps the version when only a saved report changed or the files were rewritten with the same chunks, shows the sorted projects after `loci sort` and the first ones again after `--undo`, stops answering from memory when the store is deleted, and recovers when it is back. The page refuses an answer that came from a newer copy than the one it drew, and gives up after three tries if the store never holds still.
- **Public demo:** served from a sub-path with no server behind it, it must make no request to anything but its own files, compile no WebAssembly, answer every ranking mode in the page, lead its repeats with the planted habits, and fit a phone screen.
- **Guided tour:** every card reachable by keyboard, by its dots and by a real scroll, each one lighting what it describes; it fits a phone, works with reduced motion, and leaves the viewer as it found it. A unit test checks that every result quoted on its last card appears in RESULTS.md.
- **Links, story and pictures:** a link reads back as what was written, is made of fixed names and digits only, and drops a project or a chunk counted in a different history. The story's facts are checked against an invented history with known answers, and hold nothing but numbers, dates, shares and project names. A saved picture is checked in the browser to be a PNG of the size the page reported and not an empty one, to carry the names and numbers that were on screen, and without names to have no project name or region word left. Saving sends nothing: the public demo makes no request while it does it.
- **Repeat-finder:** a hand-built store where one habit must be found and one-session emphasis, a same-day burst and a program's template must all be left out; a threshold that is not dragged up by the repeats themselves; and recovery of the instructions planted in the demo data.

## What this does not show

- "Same project" is a coarse relevance label. It shows the engine finds the right neighbourhood, not the passage that answers a prompt. In the eval and the A/B it means the folder a session was started in, not the sorted label.
- The project sort has nothing to be scored against: nobody labelled this history by hand. Its rules were checked by reading one person's sessions exchange by exchange, by folder names and counts. On that history (7,692 chunks) 68.4% came out proven, 4.4% shared, 14.0% follows and 13.2% unsorted, and 51.7% ended up under a different project than the folder their session was started in. Those figures describe what the rules did, not how often they were right. "Follows" is the weakest label: it is an inference from the work next to it.
- One person, one corpus, one embedding model.
- The A/B test used one small local model to write the questions, answer them and judge the answers, and its no-context arm had no tools and no repository. Whether a stronger agent that can also read the code gains from recall is untested.
- The repeat-finder counts repetition; it does not show that each repeat was needed or that a standing rule would have prevented it. Its kind labels come from word patterns, and a few program-written prompts can still slip through as if typed.
- The index is single-threaded, and the kernel speeds up the inner loop only: vectors are full 32-bit floats, nothing is quantised, and the graph is still built with the TypeScript loop. The kernel was measured on one machine.
- Folding was added after the first retrieval results were seen, and the same-project label can only price it, never reward it. Whether a folded list is more useful to a person or an agent is not measured.
- The session profile counts time between messages. It says nothing about what that time produced.
- The viewer's tests run in headless Chromium with a software renderer, at desktop and phone sizes. On one real GPU (Apple M5, Chromium, a 2880x1800 canvas, 6,000 messages) it holds 60 frames a second, idle and during a search. That is the display's own limit, so it shows the viewer keeps up on that machine, not how much room is left. Other GPUs and a physical phone have not been measured. Hand control is covered by unit tests of its logic, not by a test with a real hand.
- The arrangements were looked at on the invented demo data, where projects and conversations are all about the same size, and on one real, lopsided history with every letter masked, checked by counts: names shown, names overlapping, anything off the screen. That is one history. Other uneven ones are covered by unit tests of the layout. Around shows cosine similarity of whole chunks, which is the same measure the search uses and has the same limits.
- Ties draws four neighbour links per chunk, not all of them, so the share on each name is of the links drawn. The story's "closest pair" is the pair with the most of those links, which favours large projects. Certainty colours can only be seen on a sorted store, so they were checked in the browser on a stubbed one and looked at on one real history with every letter masked. Saving a picture was tested in Chromium only.
- Claude Code transcripts and ChatGPT exports are the only sources ingested today. The ChatGPT importer is tested on synthetic exports in the documented format, not yet on a real one.

## Licence

MIT. Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
