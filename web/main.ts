import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { Activity } from './Activity.ts';
import '@fontsource-variable/space-grotesk/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import { STATIC, checkStore, chunk, loadCorpus, onStoreChanged, profile, repeats, search, similar } from './api.ts';
import type { Corpus, Mode, ProfileView, RepeatsView, SearchResponse, TraceStep } from './api.ts';
import { ARRANGE, arrangeAround, arrangeClock, arrangeEchoes, arrangeNote, arrangeProjects, arrangeSessions, arrangeStrata, arrangeTies, arrangeTimeline, boxFor, echoRows, localHour, utcHour } from './arrange.ts';
import type { ArrangeInput, ArrangeName, Arrangement, EchoGroup, Lettering } from './arrange.ts';
import { Cloud } from './Cloud.ts';
import { Hud } from './hud.ts';
import { setupIntro } from './intro.ts';
import type { ToggleName } from './hud.ts';
import { Labels } from './Labels.ts';
import { Marks } from './Marks.ts';
import { OrbitRig } from './OrbitRig.ts';
import type { ColorMode } from './palette.ts';
import { forPicture, litShare, paint, paintCaption, pictureCaption, pictureCrop, pictureName } from './picture.ts';
import type { PictureType } from './picture.ts';
import { hourBin, storyCards, storyFacts } from './story-logic.ts';
import type { StoryCard, StoryExtra } from './story-logic.ts';
import { setupTour } from './tour.ts';
import { CARDS, RESULTS_URL, fitRequest, formatHash, parseHash } from './tour-logic.ts';
import type { HashRequest, ViewState } from './tour-logic.ts';
import type { TourFacts } from './tour-logic.ts';
import { Trace } from './Trace.ts';

const canvas = document.getElementById('stage') as HTMLCanvasElement;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How strongly points away from the focal distance blur, in pixels at twice the focal distance. */
const APERTURE = 9;
/** Seconds the particles take to glide from one arrangement to another. */
const GLIDE = 1.1;
const ORIGIN = new THREE.Vector3(0, 0, 0);

/** True while a deck of cards (the tour or the story) has the page. It borrows the view and gives it back. */
const touring = () => document.body.classList.contains('touring');
/** How far the map moves over for a deck's cards: they stand on the left of a wide screen and along the bottom of a narrow one. */
const deckShift = (): [right: number, up: number] => (!touring() ? [0, 0] : window.matchMedia('(max-width: 1100px)').matches ? [0, 0.2] : [0.13, 0]);

/** True when a key press belongs to something being typed or adjusted, not to the viewer. */
function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

function fail(message: string): void {
  const box = document.getElementById('fatal');
  if (!box) return;
  box.hidden = false;
  box.textContent = message;
}

/**
 * Whether the page may reload itself for new data: only once it has been open ten seconds. A page
 * that has just loaded never reloads itself, so a store that keeps changing cannot trap it in a
 * loop of reloads.
 */
function mayReloadNow(): boolean {
  return performance.now() >= 10_000;
}

/** A soft vignette drawn inside the scene, so the glow pass and the background share one image. */
function backdrop(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float; varying vec2 vUv;
      void main() {
        float d = distance(vUv, vec2(0.5, 0.55));
        // Chosen so that, after the tone curve, the centre lands near #0b1220 and the edge near #030407.
        vec3 inner = vec3(0.015, 0.0255, 0.0476);
        vec3 outer = vec3(0.004, 0.0054, 0.0092);
        gl_FragColor = vec4(mix(inner, outer, smoothstep(0.0, 0.75, d)), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

async function start(): Promise<void> {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  } catch {
    fail('This viewer needs WebGL 2, which this browser or device does not provide.');
    return;
  }
  renderer.setClearColor(0x030407, 1);
  // The shaders already write display-ready colours, so nothing should convert them again on output.
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  // Capped at 2 so high-density phones do not render four times the pixels for no visible gain.
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);

  let corpus: Corpus;
  try {
    corpus = await loadCorpus();
  } catch (err) {
    fail(`Could not load the corpus from the local server. ${err instanceof Error ? err.message : ''}`);
    return;
  }
  const { manifest, meta } = corpus;
  if (manifest.n === 0) {
    fail('The store is empty. Run `loci ingest` and `loci embed` first.');
    return;
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 200);
  const rig = new OrbitRig(camera, canvas);
  const cloud = new Cloud(renderer, corpus);
  const trace = new Trace(cloud, pixelRatio);
  scene.add(backdrop(), cloud.group, trace.group);
  if (reducedMotion) cloud.alpha = 1; // still settles, just without the idle drift afterwards

  // Glow: render the scene, then add a blurred copy of its bright parts on top. If the device
  // cannot build the pass (no float render targets), the scene is simply drawn without it.
  let composer: EffectComposer | null = null;
  let bloom: UnrealBloomPass | null = null;
  try {
    composer = new EffectComposer(renderer);
    composer.setPixelRatio(pixelRatio);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.5, 0.22);
    composer.addPass(bloom);
    // Thousands of additive points can sum far past white. A tone curve rolls the brightest
    // regions off smoothly instead of clipping them, so dense clusters keep their colour.
    renderer.toneMapping = THREE.ReinhardToneMapping;
    renderer.toneMappingExposure = 3.0; // keeps a lone point near its authored brightness
    composer.addPass(new OutputPass());
  } catch {
    composer = null;
    bloom = null;
  }

  let reveal = 1;
  let playing = false;
  let hovered = -1;
  let pointer: { x: number; y: number } | null = null;
  let pointerMoved = false;
  let downAt: { x: number; y: number } | null = null;
  let searchAbort: AbortController | null = null;
  let chunkAbort: AbortController | null = null;
  let hitSet = new Set<number>();
  let depthOn = true;
  /** How the particles are laid out now, and the shape on screen when that is not the map. */
  let arrange: ArrangeName = 'map';
  let shape: Arrangement | null = null;
  /** Where a particle is, or where it is heading while a change of arrangement is under way. */
  const where = (particle: number) => (cloud.settled ? cloud.positionOf(particle) : cloud.restOf(particle));

  const dateAt = (fraction: number) => {
    const i = Math.min(manifest.n - 1, Math.max(0, Math.round(fraction * (manifest.n - 1))));
    return new Date(meta[i * 3]! * 1000).toISOString().slice(0, 10);
  };
  const describe = (p: number) => `${manifest.projects[meta[p * 3 + 1]!]?.name ?? '?'} · ${new Date(meta[p * 3]! * 1000).toISOString().slice(0, 10)} · ${meta[p * 3 + 2] === 0 ? 'you' : 'assistant'}`;

  // --- one conversation, drawn as a path through its chunks --------------------------------------
  /** The conversation whose path is on screen, or -1. */
  let thread = -1;
  /** The particles of each conversation, in the order things were said. Built when first asked for. */
  let threads: Map<number, number[]> | null = null;
  const chunksOf = (session: number): number[] => {
    if (!threads) {
      threads = new Map();
      for (let i = 0; i < manifest.n; i++) {
        const list = threads.get(corpus.session[i]!);
        if (list) list.push(i);
        else threads.set(corpus.session[i]!, [i]);
      }
    }
    return threads.get(session) ?? [];
  };
  /** Something else took over the glow and the path: the conversation is no longer what is drawn. */
  const forgetThread = () => {
    if (thread < 0) return;
    thread = -1;
    canvas.dataset.thread = '0';
    hud.setThread(false);
  };
  const hideThread = () => {
    if (thread < 0) return;
    forgetThread();
    trace.clear();
    // Search answers, if there are any, get their glow back; the search's own path does not return.
    cloud.setGlow(
      [...hitSet].map((h) => [h, 1] as [number, number]),
      hitSet.size > 0,
    );
  };
  const showThread = (particle: number) => {
    const session = corpus.session[particle]!;
    const chunks = chunksOf(session);
    // One line from each chunk to the next thing said. It uses the search path's drawing, so it
    // follows the particles through every arrangement.
    const steps: TraceStep[] = chunks.slice(1).map((p, i) => [0, p, chunks[i]!, 1]);
    cloud.setGlow(
      chunks.map((p) => [p, p === particle ? 1 : 0.6] as [number, number]),
      true,
    );
    trace.play(steps, [], reducedMotion);
    thread = session;
    canvas.dataset.thread = String(chunks.length);
    hud.setThread(true);
    if (reveal < 1) setReveal(1); // the conversation may run past the scrubber position
    if (arrange === 'map' && chunks.length > 1) {
      const centre = new THREE.Vector3();
      for (const p of chunks) centre.add(where(p));
      centre.multiplyScalar(1 / chunks.length);
      let spread = 0;
      for (const p of chunks) spread = Math.max(spread, where(p).distanceTo(centre));
      rig.focus(centre, Math.min(8, Math.max(1.4, spread * 2.6 + 0.8)));
    }
  };

  /**
   * Selects a point and opens what was said there. A click also moves the camera to the point.
   * A link does not (`move` false): it shows the point where it stands in the whole picture.
   */
  const select = async (particle: number, move = true) => {
    cloud.selected = particle;
    syncAddress();
    // Around is always around the selected point: choosing another one re-centres on it.
    if (arrange === 'around') void openAround(particle);
    else if (move) rig.focus(where(particle), Math.min(rig.distance, 1.4));
    chunkAbort?.abort();
    chunkAbort = new AbortController();
    // A path stays while the selection moves along it, and goes when the selection leaves it.
    const same = thread >= 0 && corpus.session[particle] === thread;
    if (!same) hideThread();
    try {
      hud.showDetail(await chunk(particle, chunkAbort.signal), chunksOf(corpus.session[particle]!).length);
      if (thread >= 0 && corpus.session[particle] === thread) hud.setThread(true);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) hud.hideDetail();
    }
  };

  /** Lets go of the selected point and closes what was said there. */
  const deselect = () => {
    chunkAbort?.abort();
    hideThread();
    cloud.selected = -1;
    hud.hideDetail();
    syncAddress();
  };

  const clearSearch = () => {
    searchAbort?.abort();
    hitSet = new Set();
    cloud.setGlow([], false);
    trace.clear();
    forgetThread();
    hud.clearResults();
    canvas.dataset.hits = '0';
    marks.setPick(null);
  };

  const runSearch = async (query: string, mode: Mode) => {
    searchAbort?.abort();
    searchAbort = new AbortController();
    hud.setBusy('searching…');
    try {
      const res = await search(query, mode, hud.focusedProject, searchAbort.signal);
      const hits = res.hits.map((h) => h.particle);
      hitSet = new Set(hits);
      // Nodes the search walked through glow faintly; the answers glow fully.
      const glow: [number, number][] = res.trace.map((s) => [s[1], 0.28]);
      for (const h of hits) glow.push([h, 1]);
      cloud.setGlow(glow, true);
      trace.play(res.trace, hits, reducedMotion);
      forgetThread();
      hud.setResults(res, trace.visited, trace.layers);
      canvas.dataset.hits = String(hits.length);
      canvas.dataset.traceSteps = String(res.trace.length);
      if (hits.length > 0) {
        if (reveal < 1) setReveal(1); // answers may be newer than the scrubber position
        const centre = new THREE.Vector3();
        for (const h of hits) centre.add(where(h));
        centre.multiplyScalar(1 / hits.length);
        let spread = 0;
        for (const h of hits) spread = Math.max(spread, where(h).distanceTo(centre));
        // Close enough to read the answers, far enough to keep the path that led to them in view.
        const field = cloud.extent().radius;
        rig.focus(centre, Math.min(8, Math.max(field * 1.15, spread * 2.6 + 0.8)));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      hud.setError(err instanceof Error ? err.message : 'Search failed');
    }
  };

  // Split the packed metadata into the columns the chart reads.
  const ts = new Uint32Array(manifest.n);
  const projectOf = new Uint32Array(manifest.n);
  const roleOf = new Uint32Array(manifest.n);
  for (let i = 0; i < manifest.n; i++) {
    ts[i] = meta[i * 3]!;
    projectOf[i] = meta[i * 3 + 1]!;
    roleOf[i] = meta[i * 3 + 2]!;
  }

  const setReveal = (fraction: number) => {
    reveal = Math.min(1, Math.max(0, fraction));
    cloud.reveal = reveal;
    activity?.setReveal(reveal);
    hud.setScrub(reveal, dateAt(reveal), playing);
    canvas.dataset.reveal = reveal.toFixed(3);
    labelsStale = true;
  };

  const applyToggle = (name: ToggleName, on: boolean) => {
    if (name === 'labels') {
      // Region names describe the map. Other arrangements carry their own marks.
      labels.visible = on && arrange === 'map';
      labelsStale = true;
    } else if (name === 'dust') cloud.dustVisible = on;
    else if (name === 'glow') {
      if (bloom) bloom.enabled = on;
    } else depthOn = on;
    canvas.dataset[name] = on ? '1' : '0';
  };

  let activity: Activity | null = null;
  let labelsStale = true;
  let repeatsCache: RepeatsView | null = null;
  let profileCache: ProfileView | null = null;

  const hud = new Hud(manifest, {
    onSearch: (q, mode) => void runSearch(q, mode),
    onClear: clearSearch,
    onProject: (index) => {
      cloud.focus = index ?? -1;
      marks.setFocus(index);
      labelsStale = true;
      syncAddress();
    },
    onReveal: (fraction) => {
      playing = false;
      setReveal(fraction);
    },
    onPlay: () => {
      playing = !playing;
      if (playing && reveal >= 1) setReveal(0);
      if (playing) rig.home(); // watch the history build from a view of the whole field
      hud.setScrub(reveal, dateAt(reveal), playing);
    },
    onSelect: (particle) => void select(particle),
    onCloseDetail: deselect,
    onThread: () => {
      if (thread >= 0) hideThread();
      else if (cloud.selected >= 0) showThread(cloud.selected);
    },
    onRepeats: (open) => {
      if (!open) {
        hud.hideRepeats();
        hideThread();
        cloud.setGlow([], false);
        canvas.dataset.repeat = '0';
        marks.setPick(null);
        return;
      }
      clearSearch();
      void (async () => {
        try {
          repeatsCache ??= await repeats();
          hud.showRepeats(repeatsCache);
          canvas.dataset.repeats = String(repeatsCache.items?.length ?? 0);
        } catch (err) {
          hud.showRepeats({ available: false, reason: err instanceof Error ? err.message : 'Could not load repeats.' });
        }
      })();
    },
    onProfile: (open) => {
      if (!open) {
        hud.hideProfile();
        return;
      }
      clearSearch();
      cloud.setGlow([], false);
      canvas.dataset.repeat = '0';
      void (async () => {
        try {
          profileCache ??= await profile();
          hud.showProfile(profileCache);
          canvas.dataset.profile = profileCache.available ? '1' : '0';
        } catch (err) {
          hud.showProfile({ available: false, reason: err instanceof Error ? err.message : 'Could not load the profile.' });
        }
      })();
    },
    onRepeat: (item) => {
      // Light up every chunk where this was said, and frame them.
      trace.clear();
      forgetThread();
      hitSet = new Set(item.particles);
      // In echoes the whole picture is about what is repeated: this one is lit where it stands,
      // the other rows are left as they are to be read against it, and nothing moves.
      const inRows = arrange === 'echoes';
      cloud.setGlow(item.particles.map((p) => [p, 1] as [number, number]), !inRows);
      canvas.dataset.repeat = String(item.particles.length);
      const index = repeatsCache?.items?.indexOf(item) ?? -1;
      marks.setPick(index >= 0 ? index : null);
      if (reveal < 1) setReveal(1);
      if (item.particles.length > 0 && !inRows) {
        const centre = new THREE.Vector3();
        for (const p of item.particles) centre.add(where(p));
        centre.multiplyScalar(1 / item.particles.length);
        let spread = 0;
        for (const p of item.particles) spread = Math.max(spread, where(p).distanceTo(centre));
        rig.focus(centre, Math.min(9, Math.max(cloud.extent().radius * 1.15, spread * 2.2 + 0.8)));
      }
    },
    onColorMode: (mode) => {
      cloud.setColorMode(mode);
      activity?.setMode(mode);
      canvas.dataset.color = mode;
      syncAddress();
    },
    onToggle: applyToggle,
    onArrange: (name) => requestArrange(name),
    onPicture: (names) => savePicture(names),
    onCopyLink: () => {
      const link = formatHash(viewState());
      // The address bar says the same thing, so it can be copied from there where the clipboard is closed to the page.
      writeAddress(link);
      const url = location.origin + location.pathname + location.search + link;
      canvas.dataset.link = url;
      const copied = () => hud.notify(hud.query ? 'link copied. It opens this view, without the words you searched for.' : 'link copied. It opens this view as it is now.');
      const byHand = () => hud.notify('the link to this view is in the address bar. Copy it from there.');
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(copied, byHand);
      else byHand();
    },
  });

  const labels = new Labels(document.getElementById('labels') as HTMLElement, manifest.clusters, corpus.cluster, (centre, radius) => {
    rig.focus(centre, Math.min(6, Math.max(0.7, radius * 2.4)));
  });
  // Names and dates for the other arrangements. A name is a project: clicking it is the legend's click.
  // A row's number stands for one of the things that keep being repeated: clicking it opens that one in their list.
  const marks = new Marks(
    document.getElementById('marks') as HTMLElement,
    (project) => hud.toggleProject(project),
    (pick) => {
      if (!repeatsCache) return;
      if (!hud.repeatsOpen) {
        clearSearch();
        hud.showRepeats(repeatsCache);
        canvas.dataset.repeats = String(repeatsCache.items?.length ?? 0);
      }
      hud.focusRepeat(pick);
    },
  );
  scene.add(marks.group);
  canvas.dataset.marks = '0';
  canvas.dataset.labels = '1';
  canvas.dataset.labelCount = String(labels.count);
  canvas.dataset.dustCount = String(cloud.dustCount);

  activity = new Activity(
    document.getElementById('activity') as HTMLCanvasElement,
    document.getElementById('activity-tip') as HTMLElement,
    document.getElementById('activity-table') as HTMLElement,
    { ts, project: projectOf, role: roleOf, projectNames: manifest.projects.map((p) => p.name), placed: corpus.placed },
    (fraction) => {
      playing = false;
      setReveal(fraction);
    },
  );

  // Apply the saved view settings.
  cloud.setColorMode(hud.colorMode);
  activity.setMode(hud.colorMode);
  canvas.dataset.color = hud.colorMode;
  for (const name of ['labels', 'dust', 'glow', 'depth'] as const) applyToggle(name, hud.view.toggles[name]);
  setReveal(1);

  // --- pointer: hover and click ---------------------------------------------------------------
  canvas.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    pointerMoved = true;
  });
  canvas.addEventListener('pointerleave', () => {
    pointer = null;
    hovered = -1;
    cloud.hover = -1;
    hud.hideTooltip();
  });
  canvas.addEventListener('pointerdown', (e) => {
    downAt = { x: e.clientX, y: e.clientY };
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointerup', (e) => {
    canvas.classList.remove('dragging');
    // A click is a press and release in nearly the same place; anything else was a drag.
    if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 5) {
      // A finger does not hover, so a tap looks for a point under itself.
      const target = hovered >= 0 ? hovered : e.pointerType !== 'mouse' && cloud.settled ? pick(e.clientX, e.clientY, 22) : -1;
      if (target >= 0) void select(target);
    }
    downAt = null;
  });

  const projected = new THREE.Vector3();
  const viewProj = new THREE.Matrix4();
  /** Nearest visible particle to a screen point, within `radius` CSS pixels, or -1. */
  const pick = (x: number, y: number, radius: number): number => {
    const rect = canvas.getBoundingClientRect();
    viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const focus = hud.focusedProject;
    const limit = Math.round(reveal * (manifest.n - 1));
    let best = -1;
    let bestD = radius * radius;
    const pos = cloud.positions;
    for (let i = 0; i <= limit; i++) {
      if (focus !== null && meta[i * 3 + 1] !== focus) continue;
      projected.set(pos[i * 4]!, pos[i * 4 + 1]!, pos[i * 4 + 2]!).applyMatrix4(viewProj);
      if (projected.z < -1 || projected.z > 1) continue;
      const sx = rect.left + (projected.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (1 - (projected.y * 0.5 + 0.5)) * rect.height;
      let d = (sx - x) ** 2 + (sy - y) ** 2;
      if (hitSet.has(i)) d *= 0.35; // answers are easier to grab
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  };

  // --- keyboard -------------------------------------------------------------------------------
  window.addEventListener('keydown', (e) => {
    if (e.key === '/' && !hud.searchHasFocus) {
      e.preventDefault();
      hud.focusSearch();
    } else if (/^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target) && !touring() && document.getElementById('intro')?.hidden !== false) {
      // 1 to 9 choose an arrangement, in the order of the tabs. Never while typing, touring or being welcomed.
      const name = ARRANGE[Number(e.key) - 1];
      if (name) requestArrange(name);
    } else if (e.key === 'Escape') {
      clearSearch();
      hud.clearQuery();
      hud.hideRepeats();
      hud.hideProfile();
      deselect();
      (document.activeElement as HTMLElement | null)?.blur();
    }
  });

  // --- hand gestures: loaded only when switched on ---------------------------------------------
  // Not in the public demo: it ships no camera code, no WebAssembly and no gesture model.
  const gestureToggle = document.getElementById('gesture-toggle') as HTMLButtonElement;
  let gestures: { stop: () => void } | null = null;
  // Written out in full so the bundler can drop the branch, and with it the camera code, from the demo build.
  if (import.meta.env.MODE === 'pages') (document.getElementById('gesture') as HTMLElement).hidden = true;
  else gestureToggle.addEventListener('click', async () => {
    if (gestures) {
      gestures.stop();
      gestures = null;
      gestureToggle.textContent = 'hand control: off';
      gestureToggle.setAttribute('aria-pressed', 'false');
      rig.rates = { yaw: 0, pitch: 0, zoom: 0 };
      return;
    }
    gestureToggle.textContent = 'hand control: starting…';
    try {
      const { startGestures } = await import('./gesture/control.ts');
      gestures = await startGestures({
        rig,
        pickAt: (nx, ny) => {
          const rect = canvas.getBoundingClientRect();
          return pick(rect.left + nx * rect.width, rect.top + ny * rect.height, 40);
        },
        onPoint: (particle) => {
          hovered = particle;
          cloud.hover = particle;
        },
        onSelect: (particle) => void select(particle),
      });
      gestureToggle.textContent = 'hand control: on';
      gestureToggle.setAttribute('aria-pressed', 'true');
    } catch (err) {
      gestureToggle.textContent = 'hand control: off';
      hud.setError(err instanceof Error ? err.message : 'Could not start hand control');
    }
  });

  // --- resize and render loop -----------------------------------------------------------------
  let viewW = 1;
  let viewH = 1;
  /** How far to slide the picture right and up, as fractions of the view. */
  let viewShift: [right: number, up: number] = [0, 0];
  /** Slides the picture into the part of the screen that is free (the tour's cards, the panels around a shape). */
  const applyShift = () => {
    if (viewShift[0] !== 0 || viewShift[1] !== 0) camera.setViewOffset(viewW, viewH, -viewShift[0] * viewW, viewShift[1] * viewH, viewW, viewH);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  };
  const resize = () => {
    viewW = canvas.clientWidth;
    viewH = canvas.clientHeight;
    renderer.setSize(viewW, viewH, false);
    composer?.setSize(viewW, viewH);
    camera.aspect = viewW / Math.max(1, viewH);
    applyShift();
    cloud.resize(pixelRatio, viewH);
    trace.resize(pixelRatio, viewH);
  };
  // The canvas can change size without the window doing so (side panels, split views).
  new ResizeObserver(() => {
    resize();
    if (!shape) return;
    // A shape is built for the screen's proportions. If they changed a lot (a phone turned on its
    // side) it is built again; otherwise the camera is simply put back where the shape fits.
    const free = freeArea();
    // The islands also leave room for their names, which do not shrink with the window.
    const resized = (arrange === 'projects' || arrange === 'ties' || arrange === 'echoes') && Math.abs(Math.log(free.w / shapeWidth)) > 0.15;
    if (resized || Math.abs(Math.log(free.w / free.h / shapeAspect)) > 0.22) setArrange(arrange, { again: true, remember: false });
    else frameShape(true);
  }).observe(canvas);
  resize();

  // Frame the whole field once it has had a moment to arrange itself.
  /** Remembers the view that frames the whole field, and goes to it unless told to stay put. */
  const fit = (move = true) => {
    const { centre, radius } = cloud.extent();
    const distance = Math.min(12, Math.max(1.2, radius * 2.35));
    rig.setHome(centre, distance);
    if (move) rig.focus(centre, distance);
  };
  let fitted = false;

  // --- arrangements: other ways to lay the same particles out ------------------------------------
  const arrangeInput: ArrangeInput = {
    n: manifest.n,
    ts,
    project: projectOf,
    projectNames: manifest.projects.map((p) => p.name),
    unsorted: manifest.unsorted,
    home: corpus.home,
    session: corpus.session,
    // Your own history is read by your own clock. The demo is read by Greenwich's, so it looks the same to everyone.
    hourOf: manifest.demo ? utcHour : localHour,
    zone: manifest.demo ? 'UTC' : 'local time',
    knn: corpus.knn,
    knnWidth: manifest.knn,
  };
  /** Works out where every particle goes in an arrangement. Null for the map, which has its own places. */
  /** What "around" is centred on, and how alike that chunk is to every other. Kept so the shape can be rebuilt. */
  let around: { focus: number; sims: Float32Array } | null = null;
  let aroundAbort: AbortController | null = null;
  /** What "echoes" has rows for: the chunks of each thing that keeps being repeated. Null until that list has been read. */
  let echoes: EchoGroup[] | null = null;
  /** How much wider than its shape the framed view is, so the shape does not touch the panels. */
  const FRAME_MARGIN = 1.08;
  /** A name's letter width and the fixed room around it, in CSS pixels. Measured once, from a real mark. */
  let nameType: { letter: number; pad: number } | null = null;
  /**
   * How much room names take in a shape framed in `free`, in the shape's own units. Names are
   * drawn at one size on the screen, so in a small window they are large beside the shape.
   */
  const lettering = (free: { w: number; h: number }): Lettering | undefined => {
    if (!nameType) {
      const probe = document.createElement('span');
      probe.className = 'mark mark-name';
      (document.getElementById('marks') as HTMLElement).append(probe);
      probe.textContent = 'M'.repeat(10);
      const ten = probe.offsetWidth;
      probe.textContent = 'M'.repeat(30);
      const letter = (probe.offsetWidth - ten) / 20;
      probe.remove();
      // No layout to measure with (a hidden page): go without, and the islands are packed by size alone.
      if (!(letter > 0)) return undefined;
      // Around the letters: the mark's own padding, the gap before its count, and clear air to the next name.
      nameType = { letter, pad: ten - 10 * letter + 8 + 10 };
    }
    const box = boxFor(free.w / free.h);
    const perUnit = Math.min(free.w / box.halfW, free.h / box.halfH) / (2 * FRAME_MARGIN);
    return { letter: nameType.letter / perUnit, pad: nameType.pad / perUnit };
  };
  const build = (name: ArrangeName, free: { w: number; h: number }): Arrangement | null => {
    const aspect = free.w / free.h;
    switch (name) {
      case 'timeline':
        return arrangeTimeline(arrangeInput, aspect);
      case 'projects':
        return arrangeProjects(arrangeInput, aspect, lettering(free));
      case 'sessions':
        return arrangeSessions(arrangeInput, aspect);
      case 'around':
        return around ? arrangeAround(arrangeInput, aspect, around) : null;
      case 'clock':
        return arrangeClock(arrangeInput, aspect);
      case 'strata':
        return arrangeStrata(arrangeInput, aspect);
      case 'ties':
        return arrangeTies(arrangeInput, aspect, lettering(free));
      case 'echoes':
        return echoes ? arrangeEchoes(arrangeInput, aspect, echoes, lettering(free)) : null;
      default:
        return null; // the map has its own places
    }
  };
  /** The proportions and the width of the free area the current shape was built for. */
  let shapeAspect = 1;
  let shapeWidth = 1;
  /** Where the camera was looking from when the map was last left, to go back to. */
  let mapAngles: { theta: number; phi: number } | null = null;

  /** The part of the view the panels leave free, in CSS pixels. A shape is framed inside it. */
  /** The panels that open over the picture. */
  const PANELS = ['detail', 'results', 'repeats', 'profile'] as const;
  const freeArea = () => {
    const narrow = window.matchMedia('(max-width: 1100px)').matches;
    const edge = (selector: string, side: 'right' | 'bottom' | 'top', fallback: number) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect && rect.height > 0 ? rect[side] : fallback;
    };
    // A window too small for its panels still gets something to draw in.
    const area = (left: number, right: number, top: number, bottom: number) => {
      const w = Math.max(120, right - left);
      const h = Math.max(120, bottom - top);
      return { w, h, cx: left + w / 2, cy: top + h / 2 };
    };
    if (touring()) {
      // A deck of cards is open and the panels are put away. The live card stands on the left of
      // a wide screen and is a sheet along the bottom of a narrow one. The picture gets the rest.
      const card = document.querySelector<HTMLElement>('.tour:not([hidden]) .tour-step.live .tour-card');
      // Dates and names are written just outside a shape, so the sheet is given a wider berth than a panel.
      if (narrow) return area(16, viewW - 16, 64, viewH - 14 - (card?.offsetHeight ?? viewH * 0.48) - 34);
      return area(Math.min(88, Math.max(20, viewW * 0.05)) + (card?.offsetWidth ?? 390) + 36, viewW - 28, 64, viewH - 44);
    }
    let left = narrow ? 16 : edge('.left', 'right', 216) + 24;
    let right = viewW - (narrow ? 16 : 24);
    const top = edge('#search-form', 'bottom', 110) + 18;
    let bottom = edge('.timeline', 'top', viewH - 130) - 18;
    if (arrange === 'around' || arrange === 'echoes') {
      // Around is looked at with the selected chunk's panel open, and echoes with the list of what
      // its rows repeat, so both keep clear of whatever panels are open: beside them on a wide
      // screen, above them on a narrow one.
      for (const id of PANELS) {
        const panel = document.getElementById(id);
        if (!panel || panel.hidden) continue;
        const rect = panel.getBoundingClientRect();
        if (rect.height === 0) continue;
        if (narrow) bottom = Math.min(bottom, Math.max(top + 150, rect.top - 14));
        else if (rect.left + rect.width / 2 < viewW / 2) left = Math.max(left, rect.right + 18);
        else right = Math.min(right, rect.left - 18);
      }
    }
    return area(left, right, top, bottom);
  };

  /** Puts the camera where the current shape fills the free area, looking straight at it if it is flat. */
  const frameShape = (instant: boolean) => {
    if (!shape) return;
    const free = freeArea();
    viewShift = [(free.cx - viewW / 2) / Math.max(1, viewW), (viewH / 2 - free.cy) / Math.max(1, viewH)];
    applyShift();
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    // A shape with depth is looked at from above, so its depth takes some of the screen's height,
    // and it is as wide as its widest way round, because it may be turned.
    const deep = shape.box.halfD ?? 0;
    const phi = shape.view?.phi ?? Math.PI / 2;
    const tall = (shape.box.halfH * Math.sin(phi) + deep * Math.abs(Math.cos(phi))) / (tan * (free.h / Math.max(1, viewH)));
    const wide = Math.max(shape.box.halfW, deep) / (tan * camera.aspect * (free.w / Math.max(1, viewW)));
    // Its near side is nearer than its middle and so looks larger: stand back by its depth as well.
    const distance = Math.min(25, FRAME_MARGIN * Math.max(tall, wide) + deep);
    const angles = shape.faceOn ? { theta: 0, phi: Math.PI / 2 } : { ...shape.view };
    rig.setHome(ORIGIN, distance, angles);
    rig.focus(ORIGIN, distance, { ...angles, instant });
    // A flat shape turned edge-on shows nothing, so it does not drift round by itself.
    rig.autoRotate = !shape.faceOn;
  };

  /** The view that frames the whole map, worked out from where its particles rest. */
  let mapHome: { centre: THREE.Vector3; distance: number } | null = null;
  const mapView = () => {
    if (mapHome) return mapHome;
    const { home } = corpus;
    const n = manifest.n;
    const centre = new THREE.Vector3();
    for (let i = 0; i < n; i++) centre.add(new THREE.Vector3(home[i * 3]!, home[i * 3 + 1]!, home[i * 3 + 2]!));
    centre.multiplyScalar(1 / Math.max(1, n));
    const dist = new Float32Array(n);
    for (let i = 0; i < n; i++) dist[i] = Math.hypot(home[i * 3]! - centre.x, home[i * 3 + 1]! - centre.y, home[i * 3 + 2]! - centre.z);
    dist.sort();
    // The same rule as fit(): the 97th-percentile radius, so a few stragglers do not zoom the camera out.
    mapHome = { centre, distance: Math.min(12, Math.max(1.2, (dist[Math.floor(n * 0.97)] ?? 1) * 2.35)) };
    return mapHome;
  };

  /**
   * Lays the particles out another way and frames the result. Choosing the arrangement that is
   * already on goes back to its full view, which is how to zoom out again after looking closely.
   */
  const setArrange = (name: ArrangeName, opts: { instant?: boolean; remember?: boolean; again?: boolean } = {}) => {
    if (name === 'around' && !around) return; // nothing to be around yet
    if (name === 'echoes' && !echoes) return; // nothing to have rows for yet
    if (name === arrange && !opts.again) {
      rig.home();
      return;
    }
    const instant = opts.instant === true || reducedMotion;
    const free = freeArea();
    const next = build(name, free);
    if (arrange === 'map' && name !== 'map') mapAngles = { theta: rig.theta, phi: rig.phi };
    arrange = name;
    shape = next;
    fitted = true; // from here on the camera is placed by the arrangement, not by the first settle
    cloud.setArrangement(next ? next.targets : null, { seconds: instant ? 0 : GLIDE, pitch: next?.pitch, ties: next?.ties, quiet: next?.quiet, loud: next?.loud });
    if (next) {
      shapeAspect = free.w / free.h;
      shapeWidth = free.w;
      frameShape(instant);
    } else {
      // The map fills the view, and moves over while a deck's cards stand in front of it.
      viewShift = deckShift();
      applyShift();
      const view = mapView();
      rig.autoRotate = true;
      rig.setHome(view.centre, view.distance);
      rig.focus(view.centre, view.distance, { ...mapAngles, instant });
    }
    labels.visible = hud.view.toggles.labels && name === 'map';
    labelsStale = true;
    // The new arrangement's own names and dates arrive as its particles do, not before them.
    marks.set(next?.marks ?? [], next?.lines ?? new Float32Array(0), instant ? 0 : GLIDE * 0.75);
    marks.setFocus(hud.focusedProject);
    canvas.dataset.marks = String(marks.count);
    // Whatever was under the pointer is on its way somewhere else.
    hovered = -1;
    cloud.hover = -1;
    hud.hideTooltip();
    canvas.style.cursor = '';
    hud.setArrange(name, opts.remember !== false);
    hud.setArrangeNote(arrangeNote(name, arrangeInput, echoes ?? undefined));
    canvas.dataset.arrange = name;
    canvas.dataset.settled = '0';
    canvas.dataset.extent = next ? [next.box.halfW, next.box.halfH, ...(next.box.halfD ? [next.box.halfD] : [])].map((v) => v.toFixed(3)).join(',') : '';
    canvas.dataset.around = name === 'around' && around ? String(around.focus) : '-1';
    syncAddress();
  };

  /** Asks how alike `particle` is to everything, then arranges everything around it. */
  const openAround = async (particle: number) => {
    aroundAbort?.abort();
    aroundAbort = new AbortController();
    try {
      const sims = await similar(particle, aroundAbort.signal);
      if (sims.length !== manifest.n) throw new Error('The answer does not match the corpus');
      around = { focus: particle, sims };
      if (thread < 0) {
        // A search's path belongs to the map it was walked on. Its answers keep their glow here,
        // and nothing else is dimmed: this view is about every chunk, not only the answers.
        trace.clear();
        cloud.setGlow(
          [...hitSet].map((h) => [h, 1] as [number, number]),
          false,
        );
      }
      setArrange('around', { again: true });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) hud.setArrangeNote('Could not work out what is like this point. Try again in a moment.');
    }
  };

  // A panel opening or closing changes the room around and echoes have. For around the camera
  // follows and the shape stays. Echoes leaves room for its rows' numbers, which do not shrink
  // with the picture, so it is laid out again for the room there is now.
  const panelWatch = new MutationObserver(() => {
    if (arrange === 'around') frameShape(reducedMotion);
    else if (arrange === 'echoes') setArrange('echoes', { again: true, remember: false });
  });
  for (const id of PANELS) {
    const panel = document.getElementById(id);
    if (panel) panelWatch.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  }

  /**
   * Reads the list of things that keep being repeated, once, and keeps the chunks of each for
   * echoes to lay out. Answers with why echoes has nothing to show, or null when it has.
   */
  const readEchoes = async (): Promise<string | null> => {
    if (echoes) return null;
    try {
      repeatsCache ??= await repeats();
    } catch {
      return 'could not read what you keep repeating. Try again in a moment.';
    }
    const nothing = 'echoes shows what you keep repeating, and nothing here has been said in enough separate conversations yet.';
    if (!repeatsCache.available) return repeatsCache.reason ?? nothing;
    const groups = (repeatsCache.items ?? []).map((item) => ({ particles: item.particles }));
    if (echoRows(manifest.n, groups).groups.length === 0) return nothing;
    echoes = groups;
    hud.setArrangeEnabled('echoes', true);
    canvas.dataset.echoes = String(echoRows(manifest.n, groups).groups.length);
    return null;
  };

  /** A tab or a number key asks for an arrangement. "around" needs a selected point first, and "echoes" something repeated. */
  const requestArrange = (name: ArrangeName) => {
    if (name === 'echoes') {
      if (echoes) return setArrange(name);
      void readEchoes().then((reason) => {
        if (reason === null) return setArrange('echoes');
        hud.setArrangeNote(reason);
        hud.notify(reason);
      });
      return;
    }
    if (name !== 'around') return setArrange(name);
    if (cloud.selected < 0) {
      if (arrange === 'around') rig.home();
      else {
        const reason = 'select a point first: click one in any view, then come back here to see what is like it.';
        hud.setArrangeNote(reason);
        hud.notify(reason);
      }
      return;
    }
    if (arrange === 'around' && around?.focus === cloud.selected) return rig.home();
    void openAround(cloud.selected);
  };
  // --- a link to the view -----------------------------------------------------------------------
  /** Everything a link to this view carries: names from fixed lists and numbers, never text. */
  const viewState = (): ViewState => ({
    view: arrange,
    color: hud.colorMode,
    project: hud.focusedProject,
    reveal,
    particle: cloud.selected >= 0 ? cloud.selected : arrange === 'around' && around ? around.focus : null,
    chunks: manifest.n,
  });
  /** The link the address bar has, as far as this page knows. */
  let linkWritten = '';
  /** Puts a link in the address bar without adding a step to the browser's history. */
  const writeAddress = (link: string) => {
    try {
      history.replaceState(null, '', link);
      linkWritten = link;
    } catch {
      // Some browsers refuse when asked too often. The frame loop asks again once things are quiet.
    }
  };
  /**
   * Whether the address follows the view yet. It does once the page has opened: what the page
   * opened with (nothing, a search, a tour) stays as it was typed until something changes.
   */
  let addressLive = false;
  /**
   * How many things asked for by an address are still on their way: the request being applied
   * part by part, and an arrangement that has to fetch what it shows (around, echoes). Until
   * they have all arrived the address goes on saying what was asked for, not a half-way view.
   */
  let arriving = 0;
  /**
   * Makes the address bar say what is on screen, so that reloading the page or copying its
   * address gives this view back. Called after every step (another arrangement, colour, project
   * or point), so even a reload straight after the step keeps it. Nothing is written during a
   * tour, which borrows the view and gives it back.
   */
  const syncAddress = () => {
    if (!addressLive || arriving > 0 || touring()) return;
    const link = formatHash(viewState());
    if (link !== linkWritten) writeAddress(link);
  };
  /** Where the slider stood on the last frame, and when it last moved. */
  let revealSeen = 1;
  let slidAt = -Infinity;
  /** How long the slider has to hold still before its place is written, in milliseconds. */
  const LINK_REST = 400;
  /**
   * The slider being dragged or played moves on every frame, and browsers limit how often an
   * address may be rewritten, so its place is written once it has come to rest. Run every frame,
   * which also picks up anything a step did not report.
   */
  const followAddress = (now: number) => {
    if (reveal !== revealSeen) {
      revealSeen = reveal;
      slidAt = now;
    } else if (now - slidAt >= LINK_REST) syncAddress();
  };

  /**
   * Opens in an arrangement without making it the remembered one. Echoes has to ask what is
   * repeated first and around how alike everything is, so both arrive a moment later, and only if
   * nothing else was chosen meanwhile.
   */
  const openView = (name: ArrangeName, particle: number | null) => {
    const from = arrange;
    const arrived = () => {
      arriving--;
      syncAddress();
    };
    if (name === 'echoes') {
      arriving++;
      void readEchoes()
        .then((reason) => {
          if (reason === null && arrange === from && arrange !== 'echoes' && !touring()) setArrange('echoes', { remember: false });
        })
        .finally(arrived);
    } else if (name === 'around') {
      // Already around something: selecting the point re-centres it.
      if (particle !== null && arrange !== 'around') {
        arriving++;
        void openAround(particle).finally(arrived);
      }
    } else if (name !== arrange) setArrange(name, { remember: false });
  };

  /**
   * Shows what an address asks for. One that names a view is a link to a whole view: what it
   * leaves out is as a page that has just opened has it, which is every project, the whole
   * history and nothing selected. One that names no view changes only what it names. `first` is
   * the page opening, which falls back to the arrangement it was left in.
   */
  const applyRequest = (raw: HashRequest, first: boolean) => {
    // A deck of cards takes the selection for its own use, so an address that asks for both gets the deck.
    const asked = fitRequest(raw.tour === null && raw.story === null ? raw : { ...raw, particle: null }, manifest.n, manifest.projects.length);
    const whole = asked.view !== null;
    arriving++;
    if (asked.color !== null && asked.color !== hud.colorMode) hud.setColorMode(asked.color, false);
    if (whole || asked.project !== null) hud.setProject(asked.project);
    if (asked.reveal !== null || (whole && reveal < 1)) {
      playing = false;
      setReveal(asked.reveal ?? 1);
    }
    const view = asked.view ?? (first ? hud.view.arrange : null);
    if (view !== null) openView(view, asked.particle);
    if (asked.particle !== null) {
      if (asked.particle !== cloud.selected) void select(asked.particle, false);
    } else if (whole && cloud.selected >= 0) deselect();
    arriving--;
    syncAddress();
  };


  // --- a picture of the view --------------------------------------------------------------------
  // Made here, from what is on screen: the canvas, and over it the same names, dates and numbers
  // the page writes there. It is handed to the browser to save. Nothing is sent anywhere.
  /** How the text over the particles is set, read from the page so the picture matches the screen. */
  const pictureType = (): PictureType => {
    const probe = document.createElement('span');
    probe.className = 'mark mark-name';
    (document.getElementById('marks') as HTMLElement).append(probe);
    const style = getComputedStyle(probe);
    const root = getComputedStyle(document.documentElement);
    const type: PictureType = {
      family: style.fontFamily,
      size: parseFloat(style.fontSize) || 10.5,
      spacing: parseFloat(style.letterSpacing) || 0,
      weight: style.fontWeight || '400',
      text: style.color,
      muted: root.getPropertyValue('--muted').trim() || style.color,
      plate: style.backgroundColor,
      accent: root.getPropertyValue('--accent').trim() || style.color,
    };
    probe.remove();
    return type;
  };
  /** The colour the canvas is cleared to, which is all a picture of nothing would be. */
  const CLEAR = [3, 4, 7] as const;
  /** Room under the picture for a line saying what it is of, in CSS pixels. */
  const CAPTION = 30;
  /** What the last picture had written on it. Kept for the tests, which cannot read a picture. */
  let pictured: { names: boolean; texts: string[] } | null = null;
  const savePicture = (names: boolean) => {
    const ratio = canvas.width / Math.max(1, viewW);
    const kept = forPicture([...labels.drawn(), ...marks.drawn()], names);
    const crop = pictureCrop({ w: viewW, h: viewH }, freeArea(), !shape, kept);
    const out = document.createElement('canvas');
    const w = Math.max(1, Math.round(crop.w * ratio));
    const h = Math.max(1, Math.round(crop.h * ratio));
    out.width = w;
    out.height = h + Math.round(CAPTION * ratio);
    const brush = out.getContext('2d');
    if (!brush) {
      hud.notify('this browser could not make the picture.');
      return;
    }
    // A canvas keeps what it drew only until the browser has shown it. So the view is drawn again
    // now and read at once, and if that still came out as bare background it is tried once more.
    let lit = 0;
    for (let attempt = 0; attempt < 2 && lit === 0; attempt++) {
      if (composer) composer.render(0);
      else renderer.render(scene, camera);
      brush.setTransform(1, 0, 0, 1, 0, 0);
      brush.fillStyle = '#030407';
      brush.fillRect(0, 0, out.width, out.height);
      brush.drawImage(canvas, Math.round(crop.x * ratio), Math.round(crop.y * ratio), w, h, 0, 0, w, h);
      lit = litShare(brush.getImageData(0, 0, w, h).data, CLEAR, 8);
    }
    // From here on the brush works in the page's own pixels, measured from the corner of the view.
    brush.setTransform(ratio, 0, 0, ratio, -crop.x * ratio, -crop.y * ratio);
    const type = pictureType();
    const painted = paint(brush, kept, type);
    // The caption owns up to anything that narrows the view: one project shown alone, or the slider pulled back.
    const alone = hud.focusedProject;
    const line = pictureCaption(arrange, manifest.n, {
      ...(alone !== null ? { project: names ? (manifest.projects.find((p) => p.index === alone)?.name ?? null) : null } : {}),
      ...(reveal < 0.9995 ? { until: document.getElementById('scrub-date')?.textContent?.trim() || undefined } : {}),
    });
    paintCaption(brush, { x: crop.x + 14, y: crop.y + crop.h + CAPTION / 2 - 2 }, 'LOCI', line, type);
    canvas.dataset.pictureCaption = line;
    pictured = { names, texts: kept.flatMap((d) => (d.note ? [d.text, d.note] : [d.text])) };
    const file = pictureName(arrange, new Date());
    canvas.dataset.picture = `${out.width}x${out.height}`;
    canvas.dataset.pictureMarks = String(painted);
    // How many of those are a project's name or a region's words. None, in a picture without names.
    canvas.dataset.pictureNames = String(kept.filter((d) => d.kind !== 'other').length);
    canvas.dataset.pictureLit = lit.toFixed(4);
    out.toBlob((blob) => {
      if (!blob) {
        hud.notify('this browser could not make the picture.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      hud.notify(names ? `picture saved as ${file}, with names.` : `picture saved as ${file}, without project names or the map's words.`);
    }, 'image/png');
  };

  hud.setArrangeNote(arrangeNote('map', arrangeInput));
  canvas.dataset.arrange = 'map';
  canvas.dataset.thread = '0';
  canvas.dataset.echoes = '0';

  // Debug hook for tuning and tests, only with ?debug in the URL. Exposes rendering internals,
  // never conversation text.
  if (new URLSearchParams(location.search).has('debug')) {
    (window as unknown as Record<string, unknown>).__loci = { cloud, rig, trace, fit, bloom, labels, meta, view: () => ({ arrange, shape }), pictured: () => pictured };
  }

  let last = performance.now();
  let raf = 0;
  let seenReadbacks = -1;
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const time = now / 1000;

    if (playing) {
      setReveal(reveal + dt / 14);
      if (reveal >= 1) {
        playing = false;
        hud.setScrub(1, dateAt(1), false);
      }
    }
    rig.update(dt, reducedMotion);
    camera.updateMatrixWorld();
    // Whatever the camera is looking at is what is in focus.
    cloud.setLens(rig.distance, depthOn ? APERTURE : 0);
    cloud.update(dt, time, reducedMotion);
    trace.update(dt, time);
    if (!fitted && cloud.frame === 240) {
      fitted = true;
      // If a deck is already open (the address asked for it), it is steering the camera: only note the home view.
      fit(!touring());
    }
    const settled = cloud.settled ? '1' : '0';
    if (canvas.dataset.settled !== settled) canvas.dataset.settled = settled;
    const chosen = String(cloud.selected);
    if (canvas.dataset.selected !== chosen) {
      canvas.dataset.selected = chosen;
      hud.setArrangeEnabled('around', cloud.selected >= 0 || arrange === 'around');
    }

    // Nothing can be pointed at while it is gliding to a new place: the positions on hand are stale.
    if (pointer && pointerMoved && !rig.isDragging && cloud.settled) {
      pointerMoved = false;
      hovered = pick(pointer.x, pointer.y, 16);
      cloud.hover = hovered;
      if (hovered >= 0) hud.showTooltip(pointer.x, pointer.y, describe(hovered));
      else hud.hideTooltip();
      canvas.style.cursor = hovered >= 0 ? 'pointer' : '';
    }

    // Label centres follow the particles: recount whenever fresh positions arrive from the GPU,
    // or when what is shown has changed.
    if (labelsStale || cloud.readbacks !== seenReadbacks) {
      labels.recount(cloud.positions, Math.round(reveal * (manifest.n - 1)), hud.focusedProject, meta);
      labelsStale = false;
      seenReadbacks = cloud.readbacks;
    }
    labels.place(camera, viewW, viewH, rig.distance);
    marks.place(camera, viewW, viewH, dt);

    if (composer) composer.render(dt);
    else renderer.render(scene, camera);
    followAddress(now);

    // Hooks for the end-to-end test: counts and a few live positions, nothing private.
    if (cloud.frame % 20 === 0) {
      canvas.dataset.frame = String(cloud.frame);
      canvas.dataset.alpha = cloud.alpha.toFixed(4);
      canvas.dataset.sample = Array.from(cloud.positions.subarray(0, 12))
        .map((v) => v.toFixed(4))
        .join(',');
    }
  };
  canvas.dataset.particles = String(manifest.n);
  // --- guided tour ----------------------------------------------------------------------------
  // Each card calls the same things a visitor's clicks would, and reads its numbers from the
  // index or from a search it has just run. Nothing on a card is typed in by hand.
  const upperLayers: number[] = [];
  for (const level of corpus.level) for (let l = 1; l <= level; l++) upperLayers[l - 1] = (upperLayers[l - 1] ?? 0) + 1;
  const tourQuery = manifest.demo ? 'sourdough starter hydration' : manifest.clusters[0]?.words.join(' ') || 'tests';
  const facts: TourFacts = { n: manifest.n, knn: manifest.knn, layers: upperLayers, demo: manifest.demo, query: tourQuery };
  let tourSearch: Promise<SearchResponse> | null = null;
  const tourResult = () => (tourSearch ??= search(tourQuery, 'hybrid', null));
  const light = (glow: [number, number][]) => {
    cloud.setGlow(glow, true);
    canvas.dataset.tourGlow = String(glow.length);
  };
  let resumeArrange: ArrangeName = 'map';
  const tourReset = () => {
    clearSearch();
    hud.clearQuery();
    hud.hideRepeats();
    hud.hideProfile();
    hud.hideDetail();
    cloud.selected = -1;
    canvas.dataset.repeat = '0';
    canvas.dataset.tourGlow = '0';
    playing = false;
    if (reveal < 1) setReveal(1);
    rig.home();
  };
  const tour = setupTour(
    { name: 'tour', cards: CARDS, finish: 'Explore the map', link: { text: 'Read the measured results', href: RESULTS_URL } },
    {
      facts,
      reset: tourReset,
      shown: (open) => {
        // The tour explains the map, so it borrows it and gives the view back when it closes.
        if (open) {
          resumeArrange = arrange;
          if (arrange !== 'map') setArrange('map', { instant: true, remember: false });
        }
        viewShift = deckShift();
        resize();
        if (!open && resumeArrange !== 'map') setArrange(resumeArrange, { remember: false });
      },
      steps: [
        // Each point is one message.
        () => tourReset(),
        // One point and the points the index linked it to.
        () => {
          tourReset();
          let p = corpus.level.findIndex((l) => l >= 2);
          if (p < 0) p = corpus.level.findIndex((l) => l >= 1);
          if (p < 0) p = 0;
          const glow: [number, number][] = [[p, 1]];
          for (let j = 0; j < manifest.knn; j++) {
            const q = corpus.knn[p * manifest.knn + j]!;
            if (q !== p) glow.push([q, 0.7]);
          }
          cloud.selected = p;
          light(glow);
          rig.focus(where(p), 1.5);
        },
        // The points that also live on the upper layers.
        () => {
          tourReset();
          const glow: [number, number][] = [];
          corpus.level.forEach((l, i) => {
            if (l >= 1) glow.push([i, l >= 3 ? 1 : l === 2 ? 0.8 : 0.45]);
          });
          light(glow);
        },
        // A search: the long hops across the upper layers.
        async () => {
          tourReset();
          const res = await tourResult();
          const upper = res.trace.filter((s) => s[0] >= 1);
          facts.hops = upper.filter((s) => s[2] >= 0).length;
          facts.compared = res.trace.filter((s) => s[0] === 0).length;
          light(upper.map((s) => [s[1], 1] as [number, number]));
          trace.play(upper, [], reducedMotion);
        },
        // The same search: the careful look around on the bottom layer, and the answers.
        async () => {
          const res = await tourResult();
          const hits = res.hits.map((h) => h.particle);
          facts.compared = res.trace.filter((s) => s[0] === 0).length;
          const glow: [number, number][] = res.trace.map((s) => [s[1], 0.28]);
          for (const h of hits) glow.push([h, 1]);
          light(glow);
          canvas.dataset.hits = String(hits.length);
          trace.play(res.trace, hits, reducedMotion);
          if (hits.length > 0) {
            const centre = new THREE.Vector3();
            for (const h of hits) centre.add(where(h));
            centre.multiplyScalar(1 / hits.length);
            rig.focus(centre, Math.max(cloud.extent().radius * 1.15, 1.6));
          }
        },
        // Meaning against keywords, and what the fused list keeps.
        async () => {
          trace.clear();
          canvas.dataset.hits = '0';
          const [dense, lexical, fused] = await Promise.all([search(tourQuery, 'dense', null), search(tourQuery, 'bm25', null), tourResult()]);
          const byMeaning = new Set(dense.hits.map((h) => h.particle));
          const byWords = new Set(lexical.hits.map((h) => h.particle));
          const both = [...byMeaning].filter((p) => byWords.has(p));
          facts.both = both.length;
          facts.meaning = byMeaning.size - both.length;
          facts.keywords = byWords.size - both.length;
          facts.folded = fused.folded;
          const glow: [number, number][] = [...new Set([...byMeaning, ...byWords])].map((p) => [p, byMeaning.has(p) && byWords.has(p) ? 1 : 0.5]);
          light(glow);
          rig.home();
        },
        // The thing said in the most separate sessions.
        async () => {
          trace.clear();
          repeatsCache ??= await repeats();
          const item = repeatsCache.items?.[0];
          facts.repeat = item ? { text: item.text, sessions: item.sessions } : null;
          light(item ? item.particles.map((p) => [p, 1] as [number, number]) : []);
          if (!item) cloud.setGlow([], false);
          canvas.dataset.repeat = String(item?.particles.length ?? 0);
          rig.home();
        },
        // What the measured results say.
        () => tourReset(),
      ],
    },
    canvas,
    reducedMotion,
  );
  document.getElementById('tour-open')?.addEventListener('click', () => tour.open());

  // --- the story of this history ----------------------------------------------------------------
  // A second deck on the same machinery. Each card lays the points out another way and says one
  // thing counted from them: when each chunk was said, in which conversation and for which
  // project. What was said is not given to the counting, so no card can quote it.
  const storyExtra = (): StoryExtra => ({
    demo: manifest.demo,
    repeats: repeatsCache?.available ? (repeatsCache.items ?? []).map((item) => ({ sessions: item.sessions, times: item.occurrences })) : null,
    placed: manifest.placed,
  });
  const storyNow = storyFacts(arrangeInput, storyExtra());
  const storyDeck = storyCards(storyNow);
  /** What keeps being repeated is read after the page opens, so the cards count again once it is there. */
  const storyRecount = () => {
    if (repeatsCache && storyNow.repeats === null) Object.assign(storyNow, storyFacts(arrangeInput, storyExtra()));
  };
  /** Counts the steps taken, so one that had to wait for an answer can tell it has been overtaken. */
  let storyTurn = 0;
  /** What the story borrowed, to give back when it closes. */
  let storyResume: { arrange: ArrangeName; color: ColorMode; project: number | null } = { arrange: 'map', color: 'project', project: null };
  const storyLight = (glow: [number, number][], dim = true) => {
    cloud.setGlow(glow, dim);
    canvas.dataset.storyGlow = String(glow.length);
  };
  const storyReset = () => {
    storyTurn++;
    tourReset();
    canvas.dataset.storyGlow = '0';
  };
  /** Clears what the last card lit and lays the points out for this one, coloured by project unless the card is about something else. */
  const storyShow = (view: ArrangeName, color: ColorMode = 'project') => {
    storyReset();
    if (hud.colorMode !== color) hud.setColorMode(color, false);
    if (view !== arrange) setArrange(view, { remember: false });
  };
  const storySteps: Record<StoryCard['key'], () => void | Promise<void>> = {
    all: () => storyShow('map'),
    week: () => {
      storyShow('timeline');
      const week = storyNow.week;
      // Chunks are numbered in the order they were said, so a week is a run of numbers.
      if (week) storyLight(Array.from({ length: week.last - week.first + 1 }, (_, i) => [week.first + i, 1] as [number, number]));
    },
    project: () => storyShow('projects'),
    talk: () => {
      storyShow('sessions');
      if (storyNow.longest) storyLight(chunksOf(storyNow.longest.session).map((p) => [p, 1] as [number, number]));
    },
    hours: () => {
      storyShow('clock');
      const busiest = storyNow.hours?.hour;
      const hourOf = arrangeInput.hourOf;
      if (busiest === undefined || !hourOf) return;
      const glow: [number, number][] = [];
      for (let i = 0; i < manifest.n; i++) if (hourBin(hourOf, ts[i]!) === busiest) glow.push([i, 0.8]);
      storyLight(glow);
    },
    ties: () => {
      storyShow('ties');
      const tie = storyNow.tie;
      if (!tie) return;
      const glow: [number, number][] = [];
      for (let i = 0; i < manifest.n; i++) if (projectOf[i] === tie.a || projectOf[i] === tie.b) glow.push([i, 0.5]);
      storyLight(glow);
    },
    echoes: async () => {
      // The rows are of what keeps being repeated: a list read once, which may still be on its way.
      const turn = ++storyTurn;
      const reason = await readEchoes();
      if (turn !== storyTurn || !story.active) return;
      storyRecount();
      // With nothing repeated there are no rows to show, and the card says so over the map.
      storyShow(reason === null ? 'echoes' : 'map');
      const top = reason === null ? repeatsCache?.items?.[0] : undefined;
      if (!top) return;
      // The other rows are left as they are, to be read against the lit one.
      storyLight(top.particles.map((p) => [p, 1] as [number, number]), false);
      marks.setPick(0);
    },
    sure: () => storyShow('map', 'certainty'),
    end: () => storyShow('map'),
  };
  const story = setupTour(
    { name: 'story', cards: storyDeck, finish: 'Back to your view' },
    {
      facts: storyNow,
      reset: storyReset,
      shown: (open) => {
        if (open) {
          // The story borrows the whole picture: every project, in one view after another.
          storyResume = { arrange, color: hud.colorMode, project: hud.focusedProject };
          storyRecount();
          if (hud.focusedProject !== null) hud.setProject(null);
          // On the map the picture only has to move over for the cards. Any other view is left by the first card.
          if (arrange === 'map') {
            viewShift = deckShift();
            resize();
          }
          return;
        }
        // Closing gives back the view, the colours and the project it was opened over.
        if (hud.colorMode !== storyResume.color) hud.setColorMode(storyResume.color, false);
        if (storyResume.project !== null) hud.setProject(storyResume.project);
        if (arrange === 'map' && storyResume.arrange === 'map') {
          viewShift = deckShift();
          resize();
        } else setArrange(storyResume.arrange, { again: true, remember: false });
      },
      steps: storyDeck.map((card) => storySteps[card.key]),
    },
    canvas,
    reducedMotion,
  );
  document.getElementById('story-open')?.addEventListener('click', () => story.open());

  // The address can ask for the tour (#tour, #tour=3), for the story (#story), for a search
  // (#q=some+words) or for a view: an arrangement (#view=timeline) and with it the colours, one
  // project, a date and a selected point. Without a view, the page opens in the arrangement it was left in.
  const asked = parseHash(location.hash, CARDS.length, storyDeck.length);
  applyRequest(asked, true);
  if (STATIC) {
    // The welcome panel's "try" buttons press the real controls, so they show what a visitor would do.
    setupIntro(
      {
        search: (query) => hud.search(query),
        repeats: () => document.getElementById('open-repeats')?.click(),
        play: () => document.getElementById('play')?.click(),
        tour: () => tour.open(),
      },
      // Someone who followed a link came for what it points at, not for the welcome.
      asked.tour !== null || asked.story !== null || asked.query !== null || asked.view !== null,
    );
  }
  if (asked.tour !== null) tour.open(asked.tour);
  else if (asked.story !== null) story.open(asked.story);
  else if (asked.query !== null) hud.search(asked.query);
  // From here the address follows the view.
  linkWritten = formatHash(viewState());
  addressLive = true;
  // The address changing under an open page (a link pasted in, or edited by hand) is the same request.
  window.addEventListener('hashchange', () => {
    if (touring()) return;
    const next = parseHash(location.hash, CARDS.length, storyDeck.length);
    if (next.tour !== null) {
      tour.open(next.tour);
      return;
    }
    if (next.story !== null) {
      story.open(next.story);
      return;
    }
    applyRequest(next, false);
    if (next.query !== null) hud.search(next.query);
  });
  // The echoes tile is greyed until there is something for it to show.
  void readEchoes();
  canvas.dataset.ready = '1';
  raf = requestAnimationFrame(frame);

  // The server loads the store again when a command changes it. This page's particles then belong
  // to the old copy, so the page loads again too, carrying the view and the current search in the
  // address. The link says how many chunks it was written for, so a project or a point whose
  // number means something else in the new copy is let go of.
  onStoreChanged(() => {
    if (!mayReloadNow()) {
      hud.setError('Your history was updated. Reload the page to see it.');
      return;
    }
    const query = hud.query;
    if (!touring()) writeAddress(formatHash(viewState()) + (query ? `&q=${encodeURIComponent(query)}` : ''));
    addressLive = false; // nothing may write over that before the page goes
    location.reload();
  });

  // Stop drawing while the tab is hidden; resume cleanly when it returns.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else {
      last = performance.now();
      raf = requestAnimationFrame(frame);
      // Coming back to a tab that has been open a while is the moment to pick up new history.
      void checkStore();
    }
  });
  window.addEventListener('pagehide', () => {
    cancelAnimationFrame(raf);
    gestures?.stop();
    rig.dispose();
    marks.dispose();
    trace.dispose();
    cloud.dispose();
    composer?.dispose();
    renderer.dispose();
  });
}

void start();
