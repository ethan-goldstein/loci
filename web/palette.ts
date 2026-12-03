/**
 * Colours for the viewer and its chart.
 *
 * Categorical: three hues in a fixed order, stepped for a dark surface. The field is a scatter:
 * any two projects can end up side by side, so every PAIR of colours has to be distinguishable,
 * not just neighbours in a list. Checked with a palette validator against this app's surface
 * (#0a0e15) across all pairs, these three pass under normal vision and under simulated
 * protanopia and deuteranopia. Adding a fourth hue from the same family fails that check (orange
 * and green collapse under red-green colour blindness; red and orange are close for everyone),
 * so the three largest projects take the three slots and every further project shares one
 * neutral "other" colour. Any project can still be isolated by clicking it in the legend.
 *
 * Sequential: one hue (blue), dark to light, used when colouring by time.
 *
 * Ordered classes: how sure a chunk's project is, on a history that has been sorted. It is one
 * scale and not a set of things, so it takes two steps of the same blue, the lighter one for
 * proven and the darker for placed with less to go on, and the neutral grey for the chunks with
 * no project at all. No new hue. The sort tells five ways apart, and a step of blue for each
 * was tried first: where points pile up and glow, four blues wash out and cannot be told apart,
 * so the three ways of being placed without proof share a step and the key gives their counts.
 * The validator passes the two blues as an ordered ramp on this surface, and all three colours
 * pair by pair under normal vision, protanopia and deuteranopia.
 *
 * The shaders write straight to the canvas with no colour-space conversion, so everything here
 * stays in display (sRGB) values and matches the legend swatches exactly.
 */

export const SERIES = ['#3987e5', '#d95926', '#199e70'] as const;
export const OTHER = '#898781';
export const SLOTS = SERIES.length;

/** Oldest to newest. */
const TIME_RAMP = ['#184f95', '#256abf', '#3987e5', '#6da7ec', '#b7d3f6'] as const;

export const SPEAKER = { human: SERIES[1], assistant: SERIES[0] } as const;

/**
 * How a chunk came by its project on a sorted history. The position is the code the server sends
 * for each chunk (PLACED_NAMES in src/sort/label.ts: a unit test holds the two lists together).
 */
export const PLACED = ['unsorted', 'proven', 'shared', 'follows', 'as started'] as const;
/** What each of those says about a chunk, for the key. */
export const PLACED_MEANS = [
  'No project could be proven for it.',
  'The files it worked on are in this project.',
  'It worked on several projects, and most of the work was in this one.',
  'It did no work of its own, and the work around it was on this project.',
  'There is no transcript to read, so it keeps the folder it was started in.',
] as const;
/**
 * What the eye is asked to tell apart, surest first: a name, a colour and the codes it holds.
 * Every code is in exactly one.
 */
export const CERTAINTY = [
  { name: 'proven', color: '#6da7ec', codes: [1] },
  { name: 'less sure', color: '#256abf', codes: [2, 3, 4] },
  { name: 'unsorted', color: OTHER, codes: [0] },
] as const;

/** Which of those a code belongs to. A code this page does not know counts as having no project. */
export function certaintyClass(code: number): number {
  const found = CERTAINTY.findIndex((c) => (c.codes as readonly number[]).includes(code));
  return found < 0 ? CERTAINTY.length - 1 : found;
}

/** The colour for a chunk placed this way. */
export function certaintyColor(code: number): string {
  return CERTAINTY[certaintyClass(code)]!.color;
}

/** Every way the points can be coloured, in the order of the buttons. The last needs a sorted history. */
export const COLOR_MODES = ['project', 'time', 'speaker', 'certainty'] as const;
export type ColorMode = (typeof COLOR_MODES)[number];

export function isColorMode(value: unknown): value is ColorMode {
  return (COLOR_MODES as readonly unknown[]).includes(value);
}
export type Rgb = [number, number, number];

export function hexRgb(hex: string): Rgb {
  const ch = (i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return [ch(0), ch(1), ch(2)];
}

/** Colour of a project by its size rank (0 is the largest). */
export function projectColor(index: number): string {
  return index >= 0 && index < SLOTS ? SERIES[index]! : OTHER;
}

/** Position along the time ramp, 0 (oldest) to 1 (newest). */
export function timeRgb(t: number): Rgb {
  const x = Math.min(1, Math.max(0, t)) * (TIME_RAMP.length - 1);
  const i = Math.min(TIME_RAMP.length - 2, Math.floor(x));
  const a = hexRgb(TIME_RAMP[i]!);
  const b = hexRgb(TIME_RAMP[i + 1]!);
  const f = x - i;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export function timeColor(t: number): string {
  const [r, g, b] = timeRgb(t);
  const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** CSS gradient of the time ramp, for the legend. */
export const TIME_GRADIENT = `linear-gradient(to right, ${TIME_RAMP.join(', ')})`;
