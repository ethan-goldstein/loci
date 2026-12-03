/**
 * Saving the view as a picture. The particles are a picture already: the canvas. The names, dates
 * and numbers over them are ordinary page text, so they are painted on again here, the same words
 * in the same places. All of it happens in the page. The picture is made from what is on screen
 * and handed to the browser to save, and nothing is sent anywhere.
 *
 * A picture can be saved without names. Project names come from the person's own folders, and the
 * map's region words come from what was said, so both are left out. Dates, counts and row numbers
 * stay: they say nothing about what the work was.
 */

import type { ArrangeName } from './arrange.ts';

/** A piece of text on screen over the particles. */
export interface Drawn {
  /** A project's own name, the map's words for a region, or anything else: a date, a count, a row's number. */
  kind: 'name' | 'region' | 'other';
  text: string;
  /** A quiet figure after the text, such as a count. */
  note?: string;
  /** The box it is written in, in CSS pixels from the top left corner of the canvas. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** How strongly it is shown, from 0 to 1. */
  opacity: number;
  /** A scale label: muted, with nothing behind it. */
  quiet?: boolean;
  /** Written in the muted colour, as the group that belongs to no project is. */
  muted?: boolean;
  /** The one being read or shown alone, which carries a bar on its left. */
  marked?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * What of the text on screen goes into a picture. Anything too faint to read is left out either
 * way. Without names, a region's words are left out, and so is a project's name: the figure
 * beside the name, if it has one, stays where the name stood.
 */
export function forPicture(drawn: readonly Drawn[], names: boolean): Drawn[] {
  const out: Drawn[] = [];
  for (const d of drawn) {
    if (!(d.opacity > 0.05) || !(d.w > 0) || !(d.h > 0)) continue;
    if (names || d.kind === 'other') out.push({ ...d });
    else if (d.kind === 'name' && d.note) {
      const { note, ...rest } = d;
      out.push({ ...rest, kind: 'other', text: note });
    }
  }
  return out;
}

/**
 * The part of the view a picture takes, in CSS pixels. It is the room the panels leave free,
 * widened to take in text written just outside it, and never more than the view.
 *
 * A shape is framed in the middle of the free room. The map is not: it is drawn round the middle
 * of the whole view (`centred`), so its picture is the largest box round that middle that stays
 * clear of the panels.
 */
export function pictureCrop(view: { w: number; h: number }, free: { cx: number; cy: number; w: number; h: number }, centred: boolean, texts: readonly Rect[], pad = 14): Rect {
  let x0 = free.cx - free.w / 2;
  let x1 = free.cx + free.w / 2;
  let y0 = free.cy - free.h / 2;
  let y1 = free.cy + free.h / 2;
  if (centred) {
    const halfW = Math.min(view.w / 2 - x0, x1 - view.w / 2);
    const halfH = Math.min(view.h / 2 - y0, y1 - view.h / 2);
    // A view whose middle is under a panel has no such box. It keeps the free room.
    if (halfW >= 60 && halfH >= 60) {
      x0 = view.w / 2 - halfW;
      x1 = view.w / 2 + halfW;
      y0 = view.h / 2 - halfH;
      y1 = view.h / 2 + halfH;
    }
  }
  for (const t of texts) {
    x0 = Math.min(x0, t.x - pad);
    x1 = Math.max(x1, t.x + t.w + pad);
    y0 = Math.min(y0, t.y - pad);
    y1 = Math.max(y1, t.y + t.h + pad);
  }
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(Math.floor(view.w), Math.ceil(x1));
  y1 = Math.min(Math.floor(view.h), Math.ceil(y1));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/** The file a picture is saved as: the view it shows and the day it was saved, by this computer's calendar. */
export function pictureName(view: ArrangeName, when: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `loci-${view}-${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}.png`;
}

/**
 * The line under a picture: the view, how many chunks the history holds, and anything that
 * narrows what is shown, so a picture of part of a history does not pass for all of it. A project
 * is named only when names are wanted (`null` says one is shown without saying which).
 */
export function pictureCaption(view: ArrangeName, chunks: number, shown: { project?: string | null; until?: string } = {}): string {
  const parts: string[] = [view, `${chunks.toLocaleString('en-US')} ${chunks === 1 ? 'chunk' : 'chunks'}`];
  if (shown.project !== undefined) parts.push(shown.project === null ? 'one project only' : `${shown.project} only`);
  if (shown.until) parts.push(`up to ${shown.until}`);
  return parts.join(' · ');
}

/**
 * How much of a picture is more than background: the share of its pixels, sampled every `step`,
 * that differ from the colour the canvas is cleared to. A picture taken from a canvas the
 * browser has already cleared comes out as nothing but that colour.
 */
export function litShare(pixels: ArrayLike<number>, clear: readonly [number, number, number], step = 4): number {
  let seen = 0;
  let lit = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4 * Math.max(1, step)) {
    seen++;
    if (Math.abs(pixels[i]! - clear[0]) > 6 || Math.abs(pixels[i + 1]! - clear[1]) > 6 || Math.abs(pixels[i + 2]! - clear[2]) > 6) lit++;
  }
  return seen === 0 ? 0 : lit / seen;
}

/** How the text over the particles is set, read from the page so a picture matches the screen. */
export interface PictureType {
  family: string;
  /** Letter height and the space added between letters, in CSS pixels. */
  size: number;
  spacing: number;
  weight: string;
  /** Colours: the text, the quieter text, the plate behind a mark, and the bar on the marked one. */
  text: string;
  muted: string;
  plate: string;
  accent: string;
}

/** The parts of a 2D canvas the painter uses. A test can stand in for it. */
export type Brush = Pick<CanvasRenderingContext2D, 'font' | 'textBaseline' | 'textAlign' | 'fillStyle' | 'globalAlpha' | 'measureText' | 'fillText' | 'fillRect' | 'beginPath' | 'fill'> & {
  letterSpacing?: string;
  roundRect?: CanvasRenderingContext2D['roundRect'];
  rect: CanvasRenderingContext2D['rect'];
};

const setType = (brush: Brush, type: PictureType) => {
  brush.font = `${type.weight} ${type.size}px ${type.family}`;
  brush.textBaseline = 'middle';
  brush.textAlign = 'left';
  // Where the browser cannot space letters on a canvas, the words come out a little closer set.
  if ('letterSpacing' in brush) brush.letterSpacing = `${type.spacing}px`;
};

/**
 * Paints the text over the particles, each piece where its box stood. The page writes these in
 * capitals with a plate behind them, and so does this. Answers with how many it painted.
 */
export function paint(brush: Brush, drawn: readonly Drawn[], type: PictureType): number {
  setType(brush, type);
  // The space after the last letter is not part of the word.
  const width = (text: string) => (text ? Math.max(0, brush.measureText(text).width - ('letterSpacing' in brush ? type.spacing : 0)) : 0);
  for (const d of drawn) {
    const text = d.text.toUpperCase();
    const note = d.note ? d.note.toUpperCase() : '';
    const textW = width(text);
    const noteW = width(note);
    const gap = text && note ? 8 : 0;
    const pad = d.quiet ? 2 : 6;
    const w = textW + gap + noteW + 2 * pad;
    // Centred on the box it had on screen. With the same words that is the same place.
    const x = d.x + d.w / 2 - w / 2;
    const middle = d.y + d.h / 2;
    brush.globalAlpha = Math.min(1, Math.max(0, d.opacity));
    if (!d.quiet) {
      brush.fillStyle = type.plate;
      brush.beginPath();
      if (brush.roundRect) brush.roundRect(x, d.y, w, d.h, 3);
      else brush.rect(x, d.y, w, d.h);
      brush.fill();
      if (d.marked) {
        brush.fillStyle = type.accent;
        brush.fillRect(x, d.y, 2, d.h);
      }
    }
    brush.fillStyle = d.quiet || d.muted ? type.muted : type.text;
    if (text) brush.fillText(text, x + pad, middle);
    if (note) {
      brush.fillStyle = type.muted;
      brush.fillText(note, x + pad + textW + gap, middle);
    }
  }
  brush.globalAlpha = 1;
  return drawn.length;
}

/** Writes the line under a picture: what it is a picture of. Numbers and a view's name, never a project's. */
export function paintCaption(brush: Brush, at: { x: number; y: number }, brand: string, line: string, type: PictureType): void {
  setType(brush, { ...type, spacing: type.spacing * 2.5, weight: '600' });
  brush.globalAlpha = 1;
  brush.fillStyle = type.text;
  brush.fillText(brand, at.x, at.y);
  const brandW = brush.measureText(brand).width;
  setType(brush, type);
  brush.fillStyle = type.muted;
  brush.fillText(line.toUpperCase(), at.x + brandW + 10, at.y);
}
