import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';

export type XZ = readonly [number, number];

export function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Unlit material: output = vertex colour × instance colour. */
export function unlitMaterial(name: string, scene: Scene): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.disableLighting = true;
  m.emissiveColor = Color3.White();
  m.diffuseColor = Color3.Black();
  m.specularColor = Color3.Black();
  m.backFaceCulling = false;
  m.fogEnabled = false;
  return m;
}

/** Accumulates flat, vertex-coloured geometry (lines as ribbons, quads, triangles) into one mesh. */
export class FlatBuilder {
  private readonly pos: number[] = [];
  private readonly col: number[] = [];
  private readonly idx: number[] = [];

  get empty(): boolean {
    return this.idx.length === 0;
  }

  private vert(x: number, y: number, z: number, c: readonly number[]): number {
    this.pos.push(x, y, z);
    this.col.push(c[0], c[1], c[2], 1);
    return this.pos.length / 3 - 1;
  }

  quad(a: XZ, b: XZ, c: XZ, d: XZ, y: number, hex: string): void {
    const rgb = hexRgb(hex);
    const i0 = this.vert(a[0], y, a[1], rgb);
    const i1 = this.vert(b[0], y, b[1], rgb);
    const i2 = this.vert(c[0], y, c[1], rgb);
    const i3 = this.vert(d[0], y, d[1], rgb);
    this.idx.push(i0, i1, i2, i0, i2, i3);
  }

  rect(x0: number, z0: number, x1: number, z1: number, y: number, hex: string): void {
    this.quad([x0, z0], [x1, z0], [x1, z1], [x0, z1], y, hex);
  }

  tri(a: XZ, b: XZ, c: XZ, y: number, hex: string): void {
    const rgb = hexRgb(hex);
    const i0 = this.vert(a[0], y, a[1], rgb);
    const i1 = this.vert(b[0], y, b[1], rgb);
    const i2 = this.vert(c[0], y, c[1], rgb);
    this.idx.push(i0, i1, i2);
  }

  /** Straight ribbon from a to b; `cap` extends both ends by half the width so corners close. */
  segment(a: XZ, b: XZ, width: number, y: number, hex: string, cap = true): void {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return;
    const ux = dx / len;
    const uz = dz / len;
    const h = width / 2;
    const e = cap ? h : 0;
    const ax = a[0] - ux * e;
    const az = a[1] - uz * e;
    const bx = b[0] + ux * e;
    const bz = b[1] + uz * e;
    const nx = -uz * h;
    const nz = ux * h;
    this.quad([ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz], [ax - nx, az - nz], y, hex);
  }

  polyline(pts: readonly XZ[], width: number, y: number, hex: string): void {
    for (let i = 0; i < pts.length - 1; i++) this.segment(pts[i], pts[i + 1], width, y, hex);
  }

  /** Dashed polyline; the dash pattern runs continuously across corners. */
  dashed(pts: readonly XZ[], width: number, y: number, hex: string, dash: number, gap: number): void {
    const period = dash + gap;
    let c0 = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const ux = (b[0] - a[0]) / len;
      const uz = (b[1] - a[1]) / len;
      const c1 = c0 + len;
      for (let k = Math.floor(c0 / period); k * period < c1; k++) {
        const s0 = Math.max(k * period, c0) - c0;
        const s1 = Math.min(k * period + dash, c1) - c0;
        if (s1 - s0 > 1e-4) this.segment([a[0] + ux * s0, a[1] + uz * s0], [a[0] + ux * s1, a[1] + uz * s1], width, y, hex, false);
      }
      c0 = c1;
    }
  }

  rectOutline(x0: number, z0: number, x1: number, z1: number, width: number, y: number, hex: string, dashed?: { dash: number; gap: number }): void {
    const pts: XZ[] = [
      [x0, z0],
      [x1, z0],
      [x1, z1],
      [x0, z1],
      [x0, z0],
    ];
    if (dashed) this.dashed(pts, width, y, hex, dashed.dash, dashed.gap);
    else this.polyline(pts, width, y, hex);
  }

  /** Arrowhead with its tip at `tip`, pointing along (dx, dz). */
  arrow(tip: XZ, dx: number, dz: number, length: number, width: number, y: number, hex: string): void {
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;
    const bx = tip[0] - ux * length;
    const bz = tip[1] - uz * length;
    const nx = -uz * (width / 2);
    const nz = ux * (width / 2);
    this.tri(tip, [bx + nx, bz + nz], [bx - nx, bz - nz], y, hex);
  }

  build(name: string, scene: Scene, material: StandardMaterial): Mesh {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = this.pos;
    vd.colors = this.col;
    vd.indices = this.idx;
    const normals: number[] = [];
    VertexData.ComputeNormals(this.pos, this.idx, normals);
    vd.normals = normals;
    vd.applyToMesh(mesh, false);
    mesh.material = material;
    mesh.isPickable = false;
    return mesh;
  }
}

/** Box with per-face vertex colours: top, front (-Z, faces the camera left), right (+X). */
export function shadedBox(
  name: string,
  scene: Scene,
  size: { w: number; h: number; d: number },
  faces: { top: string; front: string; right: string },
  material: StandardMaterial,
): Mesh {
  const box = CreateBox(name, { width: size.w, height: size.h, depth: size.d }, scene);
  paintByNormal(box, faces);
  box.material = material;
  return box;
}

export function paintByNormal(mesh: Mesh, faces: { top: string; front: string; right: string }): void {
  const normals = mesh.getVerticesData(VertexBuffer.NormalKind);
  if (!normals) return;
  const top = hexRgb(faces.top);
  const front = hexRgb(faces.front);
  const right = hexRgb(faces.right);
  const colors = new Float32Array((normals.length / 3) * 4);
  for (let i = 0; i < normals.length / 3; i++) {
    const nx = normals[i * 3];
    const ny = normals[i * 3 + 1];
    const nz = normals[i * 3 + 2];
    const c = ny > 0.5 ? top : nz < -0.5 ? front : nx > 0.5 ? right : ny < -0.5 ? right : front;
    colors[i * 4] = c[0];
    colors[i * 4 + 1] = c[1];
    colors[i * 4 + 2] = c[2];
    colors[i * 4 + 3] = 1;
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors, false);
}

/** Cube edges as 12 thin bars, merged; white vertex colour so instance colour shows through. */
export function wireCube(name: string, scene: Scene, size: number, bar: number, material: StandardMaterial): Mesh {
  const parts: Mesh[] = [];
  const h = size / 2;
  const add = (w: number, ht: number, d: number, x: number, y: number, z: number) => {
    const b = CreateBox(`${name}-bar`, { width: w, height: ht, depth: d }, scene);
    b.position.set(x, y, z);
    parts.push(b);
  };
  for (const y of [-h, h]) {
    for (const z of [-h, h]) add(size + bar, bar, bar, 0, y, z);
    for (const x of [-h, h]) add(bar, bar, size + bar, x, y, 0);
  }
  for (const x of [-h, h]) for (const z of [-h, h]) add(bar, size, bar, x, 0, z);
  const merged = Mesh.MergeMeshes(parts, true, true)!;
  merged.name = name;
  paintByNormal(merged, { top: '#ffffff', front: '#ffffff', right: '#ffffff' });
  merged.material = material;
  return merged;
}
