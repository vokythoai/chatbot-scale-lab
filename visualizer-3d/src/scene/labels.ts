import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { unlitMaterial } from './geometry';

export const SANS = 'Archivo, "Helvetica Neue", Arial, sans-serif';
export const MONO = '"JetBrains Mono", ui-monospace, Menlo, monospace';
const LINE_GAP = 1.3;
const PAD_X = 0.08;
const PAD_Y = 0.06;
/** Icon edge as a multiple of the font size: about 1.6 × the cap height (cap height ≈ 0.7 em). */
const ICON_EM = 1.12;
/** Gap between an icon and its text, in em. */
const ICON_GAP_EM = 0.32;

export interface LabelLine {
  text: string;
  /** Font size in world units. */
  size: number;
  weight: 400 | 500 | 600;
  color: string;
  mono?: boolean;
  /** Brand mark drawn before the text (component titles). */
  icon?: HTMLImageElement;
}

function iconAdvance(line: LabelLine): number {
  return line.icon ? line.size * (ICON_EM + ICON_GAP_EM) : 0;
}

let measureCtx: CanvasRenderingContext2D | null = null;

function fontOf(line: LabelLine, px: number): string {
  return `${line.weight} ${px}px ${line.mono ? MONO : SANS}`;
}

/** Text width in world units. */
export function textWidth(line: LabelLine): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')!;
  measureCtx.font = fontOf(line, line.size * 100);
  // Slack covers hinting differences between the measuring and the drawing font size.
  return (measureCtx.measureText(line.text).width / 100) * 1.04 + 0.06 + iconAdvance(line);
}

export function measureLines(lines: readonly LabelLine[], minWidth = 0): { w: number; h: number } {
  let w = minWidth;
  let h = PAD_Y * 2;
  for (const l of lines) {
    w = Math.max(w, textWidth(l));
    h += l.size * LINE_GAP;
  }
  return { w: w + PAD_X * 2, h };
}

/**
 * Upright text facing the camera, drawn in a later rendering group so nothing occludes it.
 * Opaque on the colour of the plate beneath, so it needs no blending and exports with the canvas.
 */
export class ScreenLabel {
  readonly mesh: Mesh;
  private readonly tex: DynamicTexture;
  private key = '';
  private readonly pxW: number;
  private readonly pxH: number;

  constructor(
    scene: Scene,
    name: string,
    readonly w: number,
    readonly h: number,
    ppu: number,
    ground: readonly [number, number],
  ) {
    this.pxW = Math.max(8, Math.ceil(w * ppu));
    this.pxH = Math.max(8, Math.ceil(h * ppu));
    this.tex = new DynamicTexture(`${name}-tex`, { width: this.pxW, height: this.pxH }, scene, false, Texture.BILINEAR_SAMPLINGMODE);
    this.tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    this.tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.tex.hasAlpha = true;
    const mat = unlitMaterial(`${name}-mat`, scene);
    mat.diffuseTexture = this.tex;
    mat.useAlphaFromDiffuseTexture = true;
    this.mesh = CreatePlane(name, { width: w, height: h }, scene);
    this.mesh.material = mat;
    this.mesh.isPickable = false;
    this.mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.mesh.renderingGroupId = 1;
    this.mesh.position.set(ground[0], 0, ground[1]);
  }

  /**
   * Redraws only when text, colours or halo changed. Text sits on a transparent ground with a
   * halo in the colour of the plate beneath, so it reads over lines and may overhang a plate edge.
   */
  draw(lines: readonly LabelLine[], halo: string): void {
    let key = halo;
    for (const l of lines) key += `|${l.text}|${l.color}|${l.weight}|${l.icon?.src ?? ''}`;
    if (key === this.key) return;
    this.key = key;
    const ctx = this.tex.getContext() as CanvasRenderingContext2D;
    const sx = this.pxW / this.w;
    const sy = this.pxH / this.h;
    ctx.clearRect(0, 0, this.pxW, this.pxH);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = halo;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.imageSmoothingQuality = 'high';
    let y = PAD_Y;
    for (const l of lines) {
      const lh = l.size * LINE_GAP;
      const cy = (y + lh / 2) * sy;
      let x = PAD_X * sx;
      if (l.icon) {
        // Contain the mark in a square of ICON_EM, centred on the line; SVGs rasterise at this size.
        const edge = l.size * ICON_EM * sy;
        const ratio = l.icon.naturalWidth / l.icon.naturalHeight || 1;
        const iw = ratio >= 1 ? edge : edge * ratio;
        const ih = ratio >= 1 ? edge / ratio : edge;
        ctx.drawImage(l.icon, x + (edge - iw) / 2, cy - ih / 2, iw, ih);
        x += iconAdvance(l) * sx;
      }
      ctx.font = fontOf(l, l.size * sy);
      ctx.fillStyle = l.color;
      const maxW = (this.w - PAD_X) * sx - x;
      let text = l.text;
      if (ctx.measureText(text).width > maxW) {
        while (text.length > 1 && ctx.measureText(`${text}…`).width > maxW) text = text.slice(0, -1);
        text = `${text}…`;
      }
      ctx.lineWidth = Math.max(2, l.size * sy * 0.22);
      ctx.strokeText(text, x, cy);
      ctx.fillText(text, x, cy);
      y += lh;
    }
    this.tex.update(true);
  }

  dispose(): void {
    this.mesh.material?.dispose(true, true);
    this.mesh.dispose();
  }
}
