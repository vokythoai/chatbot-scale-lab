// Fixed orthographic view shared by the camera and the layout. The camera sits 35.26° above
// the ground (the isometric elevation) and is turned 20° off the front axis.
// Landscape: the request path along +X reads left → right.
// Portrait: the camera turns a quarter so the request path reads top → bottom.

export type Orientation = 'landscape' | 'portrait';

const LANDSCAPE_ALPHA = -Math.PI / 2 + (20 * Math.PI) / 180;
export const BETA = Math.acos(1 / Math.sqrt(3));

function cross(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(v: readonly number[]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

export let orientation: Orientation = 'landscape';
export let ALPHA = LANDSCAPE_ALPHA;
/** Screen right and screen up as world vectors. */
export let R: [number, number, number] = [1, 0, 0];
export let U: [number, number, number] = [0, 1, 0];
let det = 1;

export function setOrientation(next: Orientation): void {
  orientation = next;
  ALPHA = next === 'landscape' ? LANDSCAPE_ALPHA : LANDSCAPE_ALPHA + Math.PI / 2;
  const offset = [Math.cos(ALPHA) * Math.sin(BETA), Math.cos(BETA), Math.sin(ALPHA) * Math.sin(BETA)];
  const forward = [-offset[0], -offset[1], -offset[2]];
  R = norm(cross([0, 1, 0], forward));
  U = cross(forward, R);
  det = R[0] * U[2] - R[2] * U[0];
}
setOrientation('landscape');

/** World point → screen-space units (same scale as world units, y up). */
export function toScreen(x: number, y: number, z: number): [number, number] {
  return [x * R[0] + y * R[1] + z * R[2], x * U[0] + y * U[1] + z * U[2]];
}

/** Screen-space point → ground point (y = 0) that projects onto it. */
export function groundAt(sx: number, sy: number): [number, number] {
  return [(sx * U[2] - sy * R[2]) / det, (R[0] * sy - U[0] * sx) / det];
}
