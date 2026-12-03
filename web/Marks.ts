import * as THREE from 'three';
import { claimOrder } from './arrange.ts';
import type { Mark } from './arrange.ts';
import type { Drawn } from './picture.ts';

/**
 * The words, numbers and hairlines that belong to an arrangement: lane names and dates on the
 * timeline, and so on. The map has region labels (Labels.ts); every other arrangement brings its
 * own marks, computed along with its positions in arrange.ts.
 *
 * Text is ordinary DOM over the canvas, pinned each frame to a place in the scene, so it stays
 * crisp at any zoom. The guide lines are drawn in the scene itself so they sit exactly under the
 * particles they belong to.
 *
 * A name stands for a project and can be clicked to show only that project. Project names come
 * from the person's own folders, so they are written with `textContent`, never as markup. A row's
 * number can be clicked too: it stands for one of a list of things, and asks for that one.
 */

const LINE_VERT = /* glsl */ `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const LINE_FRAG = /* glsl */ `
  precision highp float;
  uniform float uOpacity;
  // The panel hairline colour, written the way the particle shaders write theirs.
  void main() { gl_FragColor = vec4(vec3(0.63, 0.73, 0.86) * uOpacity, uOpacity); }
`;

/** How strongly the guide lines are drawn once they have faded in. */
const LINE_STRENGTH = 0.2;

interface Entry {
  mark: Mark;
  el: HTMLElement;
  at: THREE.Vector3;
  /** Size of the text in CSS pixels, measured once when it was made. */
  w: number;
  h: number;
  shown: boolean;
}

export class Marks {
  /** The guide lines. Add this to the scene. */
  readonly group = new THREE.Group();
  private readonly root: HTMLElement;
  private readonly onProject: (project: number) => void;
  private readonly onPick: (pick: number) => void;
  private readonly material: THREE.ShaderMaterial;
  private readonly lines: THREE.LineSegments;
  private readonly projected = new THREE.Vector3();
  private entries: Entry[] = [];
  /** The entries in the order they claim their room: see `claimOrder`. */
  private claims: Entry[] = [];
  private focus: number | null = null;
  private picked: number | null = null;
  /** Seconds still to wait before the marks appear, so they arrive with the particles and not before. */
  private wait = 0;
  private strength = 0;

  constructor(root: HTMLElement, onProject: (project: number) => void, onPick: (pick: number) => void = () => {}) {
    this.root = root;
    this.onProject = onProject;
    this.onPick = onPick;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0 } },
      vertexShader: LINE_VERT,
      fragmentShader: LINE_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), this.material);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = -1; // under the particles
    this.lines.visible = false;
    this.group.add(this.lines);
  }

  /** How many marks the current arrangement has. */
  get count(): number {
    return this.entries.length;
  }

  /**
   * Replaces the marks. `lines` holds six numbers per guide line. `delay` is how long to wait
   * before showing them, in seconds. An empty list clears everything at once.
   */
  set(marks: readonly Mark[], lines: Float32Array, delay: number): void {
    this.root.replaceChildren();
    this.entries = [];
    this.claims = [];
    this.wait = Math.max(0, delay);
    this.strength = 0;
    this.material.uniforms.uOpacity!.value = 0;
    this.lines.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(lines.slice(), 3));
    this.lines.geometry = geometry;
    this.lines.visible = lines.length > 0;

    for (const mark of marks) {
      let el: HTMLElement;
      if (mark.kind === 'name' && mark.project !== null && mark.project !== undefined) {
        const project = mark.project;
        const button = document.createElement('button');
        button.type = 'button';
        button.title = mark.leftover ? 'Show only the chunks no project could be proven for' : `Show only ${mark.text}`;
        button.setAttribute('aria-pressed', String(this.focus === project));
        button.addEventListener('click', () => this.onProject(project));
        el = button;
      } else if (mark.kind === 'row' && mark.pick !== undefined) {
        const pick = mark.pick;
        const button = document.createElement('button');
        button.type = 'button';
        button.title = 'Read what this row repeats';
        button.setAttribute('aria-pressed', String(this.picked === pick));
        button.addEventListener('click', () => this.onPick(pick));
        el = button;
      } else el = document.createElement('span');
      el.className = `mark mark-${mark.kind}${mark.leftover ? ' leftover' : ''}`;
      el.dataset.anchor = mark.anchor;
      el.textContent = mark.text;
      if (mark.note) {
        const note = document.createElement('span');
        note.className = 'mark-note';
        note.textContent = mark.note;
        el.append(note);
      }
      this.root.append(el);
      this.entries.push({ mark, el, at: new THREE.Vector3(...mark.at), w: 0, h: 0, shown: false });
    }
    // One layout pass for all of them; the text does not change afterwards.
    for (const e of this.entries) {
      e.w = e.el.offsetWidth;
      e.h = e.el.offsetHeight;
    }
    this.order();
  }

  /** Works out who claims room first: see `claimOrder`. The row being read comes before every other mark, so it is never the one left out. */
  private order(): void {
    const claims = claimOrder(this.entries.map((e) => e.mark)).map((i) => this.entries[i]!);
    const read = claims.findIndex((e) => e.mark.kind === 'row' && e.mark.pick === this.picked);
    if (this.picked !== null && read > 0) claims.unshift(...claims.splice(read, 1));
    this.claims = claims;
  }

  /** Shows which project, if any, is being shown alone. */
  setFocus(project: number | null): void {
    this.focus = project;
    for (const e of this.entries) if (e.mark.kind === 'name' && e.el instanceof HTMLButtonElement) e.el.setAttribute('aria-pressed', String(e.mark.project === project));
  }

  /** Shows which row, if any, is the one being read. */
  setPick(pick: number | null): void {
    this.picked = pick;
    for (const e of this.entries) if (e.mark.kind === 'row' && e.el instanceof HTMLButtonElement) e.el.setAttribute('aria-pressed', String(e.mark.pick === pick));
    this.order();
  }

  /** Places the marks for this frame. Cheap: a few dozen projections and style writes. */
  place(camera: THREE.PerspectiveCamera, width: number, height: number, dt: number): void {
    if (this.entries.length === 0 && !this.lines.visible) return;
    this.wait = Math.max(0, this.wait - dt);
    const ready = this.wait === 0;
    if (ready) this.strength = Math.min(1, this.strength + dt * 3);
    this.material.uniforms.uOpacity!.value = this.strength * LINE_STRENGTH;

    const taken: { x0: number; x1: number; y0: number; y1: number }[] = [];
    for (const e of this.claims) {
      let show = ready;
      let x = 0;
      let y = 0;
      if (show) {
        this.projected.copy(e.at).project(camera);
        show = this.projected.z > -1 && this.projected.z < 1;
        x = (this.projected.x * 0.5 + 0.5) * width;
        y = (1 - (this.projected.y * 0.5 + 0.5)) * height;
      }
      if (show) {
        const x0 = e.mark.anchor === 'start' ? x : e.mark.anchor === 'end' ? x - e.w : x - e.w / 2;
        const box = { x0, x1: x0 + e.w, y0: y - e.h / 2, y1: y + e.h / 2 };
        // On screen, and clear of the marks already placed. Those that claimed first keep their place.
        show = box.x1 > 0 && box.x0 < width && box.y1 > 0 && box.y0 < height && !taken.some((t) => box.x0 < t.x1 + 6 && box.x1 > t.x0 - 6 && box.y0 < t.y1 + 2 && box.y1 > t.y0 - 2);
        if (show) taken.push(box);
      }
      if (!show) {
        if (e.shown) {
          e.shown = false;
          e.el.style.opacity = '0';
          e.el.style.pointerEvents = 'none';
        }
        continue;
      }
      if (!e.shown) {
        e.shown = true;
        e.el.style.opacity = '1';
        e.el.style.pointerEvents = e.el instanceof HTMLButtonElement ? 'auto' : 'none';
      }
      const shift = e.mark.anchor === 'start' ? '0' : e.mark.anchor === 'end' ? '-100%' : '-50%';
      e.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${shift}, -50%)`;
    }
  }

  /**
   * The marks as they stand on screen, for a picture of the view: what each says and the box it is
   * in, measured from the corner of the canvas. A mark is a name only when it is a project's own:
   * the group that belongs to none, and a lane shared by several, are not.
   */
  drawn(): Drawn[] {
    const origin = this.root.getBoundingClientRect();
    const out: Drawn[] = [];
    for (const e of this.entries) {
      if (!e.shown) continue;
      const box = e.el.getBoundingClientRect();
      const { mark } = e;
      const own = mark.kind === 'name' && mark.project !== null && mark.project !== undefined && !mark.leftover;
      out.push({
        kind: own ? 'name' : 'other',
        text: mark.text,
        ...(mark.note ? { note: mark.note } : {}),
        x: box.left - origin.left,
        y: box.top - origin.top,
        w: box.width,
        h: box.height,
        opacity: Number(getComputedStyle(e.el).opacity),
        ...(mark.kind === 'tick' ? { quiet: true } : {}),
        ...(mark.leftover ? { muted: true } : {}),
        ...(e.el.getAttribute('aria-pressed') === 'true' ? { marked: true } : {}),
      });
    }
    return out;
  }

  dispose(): void {
    this.lines.geometry.dispose();
    this.material.dispose();
  }
}
