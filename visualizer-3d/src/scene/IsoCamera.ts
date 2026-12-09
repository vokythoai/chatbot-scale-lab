import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { ALPHA, BETA, groundAt, toScreen } from './projection';

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Screen-space box (world units, y up). */
export interface ScreenBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Orthographic camera at fixed angles with zoom and pan in screen space. */
export class IsoCamera {
  readonly camera: ArcRotateCamera;
  /** What the fit frames (nodes, edges, labels); outer plates may crop. */
  private content: ScreenBox = { x0: 0, x1: 1, y0: 0, y1: 1 };
  /** Everything drawn: panning stops at its edges. */
  private bounds: ScreenBox = { x0: 0, x1: 1, y0: 0, y1: 1 };
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private viewW = 1;
  private viewH = 1;
  /** Content centre in screen units (after pan). */
  private cx = 0;
  private cy = 0;
  /** World units per CSS pixel at fit. */
  private fitScale = 0.03;
  private zoom = 1;

  constructor(scene: Scene) {
    this.camera = new ArcRotateCamera('iso', ALPHA, BETA, 200, Vector3.Zero(), scene);
    this.camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
    this.camera.minZ = 1;
    this.camera.maxZ = 600;
    this.camera.inputs.clear();
  }

  setContent(fit: ScreenBox, bounds: ScreenBox): void {
    this.content = fit;
    this.bounds = bounds;
  }

  setViewport(w: number, h: number, insets: Insets): void {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
    this.insets = insets;
    this.fit();
  }

  /** Reset zoom and pan so the content fits the free area with an even margin. */
  fit(): void {
    const margin = 0.03 * Math.min(this.viewW, this.viewH);
    const availW = Math.max(40, this.viewW - this.insets.left - this.insets.right - 2 * margin);
    const availH = Math.max(40, this.viewH - this.insets.top - this.insets.bottom - 2 * margin);
    const c = this.content;
    this.fitScale = Math.max((c.x1 - c.x0) / availW, (c.y1 - c.y0) / availH);
    this.zoom = 1;
    this.cx = (c.x0 + c.x1) / 2;
    this.cy = (c.y0 + c.y1) / 2;
    this.apply();
  }

  /** Centre a screen box at a given zoom. */
  focus(box: ScreenBox, zoom: number): void {
    this.zoom = zoom;
    this.cx = (box.x0 + box.x1) / 2;
    this.cy = (box.y0 + box.y1) / 2;
    this.apply();
  }

  get scale(): number {
    return this.fitScale / this.zoom;
  }

  /** CSS pixels per screen unit at the current zoom. */
  get pixelsPerUnit(): number {
    return 1 / this.scale;
  }

  panBy(dxPx: number, dyPx: number): void {
    this.cx -= dxPx * this.scale;
    this.cy += dyPx * this.scale;
    this.clampPan();
    this.apply();
  }

  /** Zoom keeping the point under (px, py) CSS pixels fixed. */
  zoomAt(factor: number, px: number, py: number): void {
    const before = this.screenToContent(px, py);
    this.zoom = Math.max(0.7, Math.min(5, this.zoom * factor));
    this.apply();
    const after = this.screenToContent(px, py);
    this.cx += before[0] - after[0];
    this.cy += before[1] - after[1];
    this.clampPan();
    this.apply();
  }

  /** World point → CSS pixels relative to the canvas. */
  worldToScreen(x: number, y: number, z: number): [number, number] {
    const [sx, sy] = toScreen(x, y, z);
    return this.contentToPx(sx, sy);
  }

  /** Screen-unit point → CSS pixels relative to the canvas. */
  contentToPx(sx: number, sy: number): [number, number] {
    const s = this.scale;
    const ox = this.insets.left + (this.viewW - this.insets.left - this.insets.right) / 2;
    const oy = this.insets.top + (this.viewH - this.insets.top - this.insets.bottom) / 2;
    return [ox + (sx - this.cx) / s, oy - (sy - this.cy) / s];
  }

  private screenToContent(px: number, py: number): [number, number] {
    const s = this.scale;
    const ox = this.insets.left + (this.viewW - this.insets.left - this.insets.right) / 2;
    const oy = this.insets.top + (this.viewH - this.insets.top - this.insets.bottom) / 2;
    return [this.cx + (px - ox) * s, this.cy - (py - oy) * s];
  }

  private clampPan(): void {
    const c = this.bounds;
    this.cx = Math.max(c.x0, Math.min(c.x1, this.cx));
    this.cy = Math.max(c.y0, Math.min(c.y1, this.cy));
  }

  private apply(): void {
    const [x, z] = groundAt(this.cx, this.cy);
    this.camera.target.set(x, 0, z);
    this.camera.alpha = ALPHA;
    this.camera.beta = BETA;
    this.camera.radius = 200;
    const s = this.scale;
    const l = this.insets.left;
    const r = this.insets.right;
    const t = this.insets.top;
    const btm = this.insets.bottom;
    const availW = this.viewW - l - r;
    const availH = this.viewH - t - btm;
    this.camera.orthoLeft = -(l + availW / 2) * s;
    this.camera.orthoRight = (r + availW / 2) * s;
    this.camera.orthoTop = (t + availH / 2) * s;
    this.camera.orthoBottom = -(btm + availH / 2) * s;
  }
}
