import type { NodeKind, RegionKind, StageTopology, TopoEdge, TopoNode, TopoRegion } from '../model/topology';
import type { XZ } from './geometry';
import type { ScreenBox } from './IsoCamera';
import { type LabelLine, measureLines, textWidth } from './labels';
import { iconImage } from '../theme/icons';
import type { ThemeName } from '../theme/palette';
import { groundAt, orientation, R, toScreen, U } from './projection';

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** Base label type sizes in screen units (1 unit = 1 world unit at the camera scale). */
const LABEL_BASE = {
  title: 0.54,
  detail: 0.45,
  state: 0.45,
  edge: 0.4,
  region: 0.4,
} as const;

/** Label sizes in use: the base sizes times the current label scale. */
export const LABEL: Record<keyof typeof LABEL_BASE, number> = { ...LABEL_BASE };
/** Smallest label (edge, protocol and region names) at label scale 1. */
export const SMALLEST_LABEL = Math.min(LABEL_BASE.edge, LABEL_BASE.region);

let labelScale = 1;
let showDetails = true;

/**
 * Scale every label (so small views keep a readable minimum size) and choose whether
 * component labels carry their detail line. Applies to the next `buildLayout`.
 */
export function setLabelOptions(scale: number, details: boolean): void {
  labelScale = scale;
  showDetails = details;
  for (const k of Object.keys(LABEL_BASE) as Array<keyof typeof LABEL_BASE>) LABEL[k] = LABEL_BASE[k] * scale;
}

export function labelOptions(): { scale: number; details: boolean } {
  return { scale: labelScale, details: showDetails };
}

const SIZE: Record<NodeKind, { w: number; d: number; h: number }> = {
  external: { w: 2.2, d: 2.2, h: 0.34 },
  service: { w: 2.4, d: 1.4, h: 0.22 },
  proxy: { w: 2.8, d: 1.6, h: 0.32 },
  deployment: { w: 3.2, d: 2.1, h: 0.36 },
  stream: { w: 2.6, d: 1.6, h: 0.42 },
  pubsub: { w: 2.6, d: 1.6, h: 0.42 },
  store: { w: 2.6, d: 1.6, h: 0.42 },
  monitor: { w: 2.6, d: 1.6, h: 0.42 },
  controller: { w: 2.6, d: 1.4, h: 0.24 },
};

const PLATE_TOP: Record<RegionKind, number> = { cluster: 0.05, control: 0.1, namespace: 0.1, pool: 0.15 };
export const LID = 0.08;
export const POD = { size: 0.46, pitch: 0.6 } as const;
export const EDGE_Y = 0.19;
const BLOCK_MARGIN = 0.12;
const LABEL_GAP = 0.22;
/** Reserved width of a component label so the live state line never pushes into a neighbour. */
const LABEL_WIDTH = { deployment: 4.4, controller: 5.4, other: 4.5 } as const;

export interface PlacedLabel {
  /** Screen box (screen units, y up). */
  box: ScreenBox;
  /** Ground point under the box centre (billboard position). */
  ground: XZ;
}

export interface BlockLayout {
  node: TopoNode;
  rect: Rect;
  cx: number;
  cz: number;
  /** Plate top under the block. */
  baseY: number;
  /** Top of the lid. */
  topY: number;
  label: PlacedLabel;
  pods: { cols: number; rows: number } | null;
}

export interface EdgeLayout {
  edge: TopoEdge;
  index: number;
  pts: XZ[];
  cum: number[];
  length: number;
  label: PlacedLabel & { line: LabelLine };
}

export interface RegionLayout {
  region: TopoRegion;
  rect: Rect;
  topY: number;
  label: PlacedLabel;
}

export interface Layout {
  blocks: Map<string, BlockLayout>;
  edges: EdgeLayout[];
  regions: RegionLayout[];
  /** Everything drawn, plates included, in screen units (pan limits). */
  screen: ScreenBox;
  /** What the camera fits: nodes, edges and all labels; outer plates may crop. Portrait: the request-path column. */
  fit: ScreenBox;
}

function union(a: Rect, b: Rect): Rect {
  return { x0: Math.min(a.x0, b.x0), z0: Math.min(a.z0, b.z0), x1: Math.max(a.x1, b.x1), z1: Math.max(a.z1, b.z1) };
}

function inside(p: XZ, r: Rect): boolean {
  return p[0] > r.x0 && p[0] < r.x1 && p[1] > r.z0 && p[1] < r.z1;
}

function lerp(a: XZ, b: XZ, t: number): XZ {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Parameter where a segment starting inside r leaves it. */
function exitT(a: XZ, b: XZ, r: Rect): number {
  let t = 1;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  if (dx > 0) t = Math.min(t, (r.x1 - a[0]) / dx);
  if (dx < 0) t = Math.min(t, (r.x0 - a[0]) / dx);
  if (dz > 0) t = Math.min(t, (r.z1 - a[1]) / dz);
  if (dz < 0) t = Math.min(t, (r.z0 - a[1]) / dz);
  return Math.max(0, t);
}

/** Parameter where a segment starting outside r enters it. */
function enterT(a: XZ, b: XZ, r: Rect): number {
  let t = 0;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  if (dx > 0 && a[0] < r.x0) t = Math.max(t, (r.x0 - a[0]) / dx);
  if (dx < 0 && a[0] > r.x1) t = Math.max(t, (r.x1 - a[0]) / dx);
  if (dz > 0 && a[1] < r.z0) t = Math.max(t, (r.z0 - a[1]) / dz);
  if (dz < 0 && a[1] > r.z1) t = Math.max(t, (r.z1 - a[1]) / dz);
  return Math.min(1, t);
}

function clipPolyline(pts: XZ[], from: Rect, to: Rect): XZ[] {
  let i = 0;
  while (i < pts.length - 2 && inside(pts[i + 1], from)) i++;
  const out: XZ[] = [inside(pts[i], from) ? lerp(pts[i], pts[i + 1], exitT(pts[i], pts[i + 1], from)) : pts[i]];
  for (let j = i; j < pts.length - 1; j++) {
    const a = pts[j];
    const b = pts[j + 1];
    if (inside(b, to)) {
      out.push(lerp(a, b, enterT(a, b, to)));
      return out;
    }
    out.push(b);
  }
  return out;
}

function expand(r: Rect, m: number): Rect {
  return { x0: r.x0 - m, z0: r.z0 - m, x1: r.x1 + m, z1: r.z1 + m };
}

function place(box: ScreenBox): PlacedLabel {
  return { box, ground: groundAt((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2) };
}

function boxUnion(a: ScreenBox, b: ScreenBox): ScreenBox {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

function overlaps(a: ScreenBox, b: ScreenBox): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function overlapArea(a: ScreenBox, b: ScreenBox): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Ground rectangle a plate must cover for a label (for region bounds). */
function footprint(box: ScreenBox, mode: 'full' | 'lower'): Rect {
  // Labels carry a halo, so their side margins may overhang a plate. Labels set above a block
  // outside the control band only reserve their lower part, so they don't push plates far back.
  const ix = (box.x1 - box.x0) * 0.15;
  const b =
    mode === 'lower'
      ? { x0: box.x0 + ix, x1: box.x1 - ix, y0: box.y0, y1: box.y0 + (box.y1 - box.y0) * 0.4 }
      : { x0: box.x0 + ix, x1: box.x1 - ix, y0: box.y0, y1: box.y1 };
  const pts = [groundAt(b.x0, b.y0), groundAt(b.x1, b.y0), groundAt(b.x1, b.y1), groundAt(b.x0, b.y1)];
  return {
    x0: Math.min(...pts.map((p) => p[0])),
    x1: Math.max(...pts.map((p) => p[0])),
    z0: Math.min(...pts.map((p) => p[1])),
    z1: Math.max(...pts.map((p) => p[1])),
  };
}

export function staticLabelLines(node: TopoNode, ink: string, muted: string, theme: ThemeName): LabelLine[] {
  const lines: LabelLine[] = [{ text: node.label, size: LABEL.title, weight: 600, color: ink, icon: iconImage(node, theme) }];
  if (showDetails) lines.push({ text: node.detail, size: LABEL.detail, weight: 400, color: muted });
  return lines;
}

export function buildLayout(topo: StageTopology): Layout {
  const regionById = new Map(topo.regions.map((r) => [r.id, r]));
  const depth = (id: string | null): number => {
    let d = 0;
    let cur = id ? regionById.get(id) : undefined;
    while (cur) {
      d++;
      cur = cur.parent ? regionById.get(cur.parent) : undefined;
    }
    return d;
  };

  let screen: ScreenBox | null = null;
  const grow = (sx: number, sy: number) => {
    screen = screen
      ? { x0: Math.min(screen.x0, sx), y0: Math.min(screen.y0, sy), x1: Math.max(screen.x1, sx), y1: Math.max(screen.y1, sy) }
      : { x0: sx, y0: sy, x1: sx, y1: sy };
  };
  const growBox = (b: ScreenBox) => {
    grow(b.x0, b.y0);
    grow(b.x1, b.y1);
  };
  /** Request-path column: the data row and its labels (portrait fits its width). */
  let spine: ScreenBox | null = null;
  const growSpine = (b: ScreenBox) => {
    spine = spine ? { x0: Math.min(spine.x0, b.x0), y0: Math.min(spine.y0, b.y0), x1: Math.max(spine.x1, b.x1), y1: Math.max(spine.y1, b.y1) } : { ...b };
  };
  const gap = LABEL_GAP * labelScale;
  /** Screen silhouettes of blocks (with their status outline), which labels must not cover. */
  const silhouettes: ScreenBox[] = [];
  const portrait = orientation === 'portrait';
  // Landscape views are height-bound, so grown labels get room by spreading the columns
  // apart (blocks keep their size); portrait keeps its grid.
  const spread = portrait ? 1 : labelScale;

  const blocks = new Map<string, BlockLayout>();
  for (const node of topo.nodes) {
    const s = SIZE[node.kind];
    const cx = node.grid.x * spread;
    const cz = node.grid.z;
    const rect = { x0: cx - s.w / 2, z0: cz - s.d / 2, x1: cx + s.w / 2, z1: cz + s.d / 2 };
    const region = node.region ? regionById.get(node.region) : undefined;
    const baseY = region ? PLATE_TOP[region.kind] : 0;
    const topY = baseY + s.h + LID;
    let pods: BlockLayout['pods'] = null;
    if (node.kind === 'deployment' && node.replicas && node.replicas.max > 0) {
      const cols = Math.min(4, node.replicas.max);
      pods = { cols, rows: Math.ceil(node.replicas.max / cols) };
    }
    const lines = staticLabelLines(node, '#000', '#000', 'light');
    lines.push({ text: 'state', size: LABEL.state, weight: 500, color: '#000' });
    const reserve = (node.kind === 'deployment' ? LABEL_WIDTH.deployment : node.kind === 'controller' ? LABEL_WIDTH.controller : LABEL_WIDTH.other) * labelScale;
    const m = measureLines(lines, reserve);
    const corners: Array<[number, number]> = [
      [rect.x0, rect.z0],
      [rect.x1, rect.z0],
      [rect.x1, rect.z1],
      [rect.x0, rect.z1],
    ];
    const base = corners.map(([x, z]) => toScreen(x, 0, z));
    const tops = corners.map(([x, z]) => toScreen(x, topY + (pods ? POD.size : 0), z));
    const all = [...base, ...tops];
    const minX = Math.min(...all.map((p) => p[0]));
    const maxX = Math.max(...all.map((p) => p[0]));
    const minY = Math.min(...base.map((p) => p[1]));
    const maxY = Math.max(...tops.map((p) => p[1]));
    const midY = (minY + maxY) / 2;
    // Status outlines sit 0.3 world units outside the block.
    silhouettes.push({ x0: minX - 0.45, x1: maxX + 0.45, y0: minY - 0.35, y1: maxY + 0.15 });
    const front = (node.labelSide ?? 'front') === 'front';
    let box: ScreenBox;
    if (portrait) {
      // Front is screen-left, back is screen-right.
      box = front
        ? { x1: minX - gap, x0: minX - gap - m.w, y0: midY - m.h / 2, y1: midY + m.h / 2 }
        : { x0: maxX + gap, x1: maxX + gap + m.w, y0: midY - m.h / 2, y1: midY + m.h / 2 };
    } else if (front) {
      // Hang below the lowest base corner, left-aligned with the front-left corner.
      const left = toScreen(rect.x0, 0, rect.z0)[0];
      box = { x0: left, x1: left + m.w, y1: minY - gap, y0: minY - gap - m.h };
    } else {
      // Sit above the highest top corner, left-aligned with the back-left corner.
      const left = toScreen(rect.x0, 0, rect.z1)[0];
      box = { x0: left, x1: left + m.w, y0: maxY + gap, y1: maxY + gap + m.h };
    }
    blocks.set(node.id, { node, rect, cx, cz, baseY, topY, label: place(box), pods });
    growBox(box);
    for (const p of all) grow(p[0], p[1]);
    if (node.grid.z === 0 && node.kind !== 'monitor') {
      growSpine(box);
      growSpine({ x0: minX, x1: maxX, y0: minY, y1: maxY });
    }
  }

  // Edge routes first, so every label can keep clear of every line.
  const routes = topo.edges.map((edge) => {
    const a = blocks.get(edge.from)!;
    const b = blocks.get(edge.to)!;
    const raw: XZ[] = [[a.cx, a.cz], ...(edge.via ?? []).map((p) => [p[0] * spread, p[1]] as XZ), [b.cx, b.cz]];
    const pts = clipPolyline(raw, expand(a.rect, BLOCK_MARGIN), expand(b.rect, BLOCK_MARGIN));
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    // Screen samples along the line, for label avoidance.
    const samples: Array<[number, number]> = [];
    for (let i = 1; i < pts.length; i++) {
      const n = Math.max(1, Math.ceil((cum[i] - cum[i - 1]) / 0.25));
      for (let k = 0; k <= n; k++) {
        const q = lerp(pts[i - 1], pts[i], k / n);
        samples.push(toScreen(q[0], EDGE_Y, q[1]));
      }
    }
    for (const p of pts) {
      const sp = toScreen(p[0], EDGE_Y, p[1]);
      grow(sp[0], sp[1]);
    }
    return { pts, cum, length: cum[cum.length - 1], samples };
  });

  // Edge labels. A label starts at `labelAt` on its preferred side, then tries nearby spots on both
  // sides until it covers no block, status outline, label or other line.
  const nodeLabels = [...blocks.values()].map((b) => b.label.box);
  const edgeLabels: ScreenBox[] = [];
  const edges: EdgeLayout[] = topo.edges.map((edge, index) => {
    const { pts, cum, length } = routes[index];
    const line: LabelLine = { text: edge.label, size: LABEL.edge, weight: 500, color: '#000' };
    const w = textWidth(line) + 0.16;
    const h = LABEL.edge * 1.3 + 0.06;
    const boxAt = (frac: number, flip: boolean, off: number): ScreenBox => {
      const at = frac * length;
      let seg = 0;
      while (seg < pts.length - 2 && cum[seg + 1] < at) seg++;
      const p0 = pts[seg];
      const p1 = pts[seg + 1];
      const segLen = cum[seg + 1] - cum[seg];
      const t = segLen > 0 ? Math.max(0, Math.min(1, (at - cum[seg]) / segLen)) : 0;
      const mid = lerp(p0, p1, t);
      const [mx, my] = toScreen(mid[0], EDGE_Y, mid[1]);
      const [ax, ay] = toScreen(p0[0], EDGE_Y, p0[1]);
      const [bx, by] = toScreen(p1[0], EDGE_Y, p1[1]);
      if (Math.abs(bx - ax) >= Math.abs(by - ay)) {
        return flip ? { x0: mx - w / 2, x1: mx + w / 2, y1: my - off, y0: my - off - h } : { x0: mx - w / 2, x1: mx + w / 2, y0: my + off, y1: my + off + h };
      }
      return flip ? { x1: mx - off, x0: mx - off - w, y0: my - h / 2, y1: my + h / 2 } : { x0: mx + off, x1: mx + off + w, y0: my - h / 2, y1: my + h / 2 };
    };
    // Covered area, labels weighted over outlines; the first spot with none wins, else the least covered.
    const cost = (box: ScreenBox) => {
      let c = 0;
      for (const s of silhouettes) c += overlapArea(box, s);
      for (const l of nodeLabels) c += 2 * overlapArea(box, l);
      for (const l of edgeLabels) c += 2 * overlapArea(box, l);
      for (let j = 0; j < routes.length; j++) {
        if (j === index) continue;
        for (const [x, y] of routes[j].samples) if (x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1) c += 0.05;
      }
      return c;
    };
    const base = edge.labelAt ?? 0.5;
    const pref = edge.labelFlip ?? false;
    let box = boxAt(base, pref, 0.14);
    let best = Infinity;
    // Spots beside the line first; a short line between two outlines may need the far offset.
    search: for (const off of [0.14, 0.55]) {
      for (let step = 0; step <= 14; step++) {
        const frac = base + (step % 2 === 0 ? 1 : -1) * Math.ceil(step / 2) * 0.06;
        if (frac < 0.06 || frac > 0.94) continue;
        for (const flip of [pref, !pref]) {
          const cand = boxAt(frac, flip, off);
          const c = cost(cand);
          if (c < best) {
            best = c;
            box = cand;
          }
          if (c === 0) break search;
        }
      }
    }
    edgeLabels.push(box);
    growBox(box);
    return { edge, index, pts, cum, length, label: { ...place(box), line } };
  });

  // Regions, deepest first. Each plate keeps a strip at its front for its name.
  const regionRects = new Map<string, Rect>();
  const regionLabelH = LABEL.region * 1.3 + 0.06;
  // Landscape: the name strip runs along the front (-Z); portrait: along the far end (+X, screen bottom).
  // The extra 0.5 clears member labels whose lower-left corner sits left of the plate corner.
  const strip = (regionLabelH + 0.84) / (portrait ? Math.abs(U[0]) : U[2]);
  /** Whether a region's plate holds blocks of `nodeRegion` (the region itself or a descendant). */
  const holds = (regionId: string, nodeRegion: string | null): boolean => {
    for (let cur = nodeRegion ? regionById.get(nodeRegion) : undefined; cur; cur = cur.parent ? regionById.get(cur.parent) : undefined) {
      if (cur.id === regionId) return true;
    }
    return false;
  };
  const ordered = [...topo.regions].sort((r1, r2) => depth(r2.id) - depth(r1.id));
  for (const region of ordered) {
    let r: Rect | null = null;
    for (const b of blocks.values()) {
      if (b.node.region !== region.id) continue;
      const mode = b.node.labelSide === 'back' && region.kind !== 'control' ? 'lower' : 'full';
      const own = union(b.rect, footprint(b.label.box, mode));
      r = r ? union(r, own) : own;
    }
    for (const child of topo.regions) {
      if (child.parent !== region.id) continue;
      const cr = regionRects.get(child.id);
      if (cr) r = r ? union(r, cr) : cr;
    }
    if (region.parent === null) {
      for (const e of edges) {
        if (!blocks.get(e.edge.from)!.node.region || !blocks.get(e.edge.to)!.node.region) continue;
        for (const p of e.pts) r = r ? union(r, { x0: p[0], x1: p[0], z0: p[1], z1: p[1] }) : { x0: p[0], x1: p[0], z0: p[1], z1: p[1] };
      }
    }
    if (!r) continue;
    const pad = 0.3;
    // Landscape control plate keeps its strip at the back: scale lanes enter it from the front.
    const back = !portrait && region.kind === 'control';
    let rect: Rect = {
      x0: r.x0 - pad,
      x1: r.x1 + pad + (portrait ? strip : 0),
      z0: r.z0 - pad - (back || portrait ? 0 : strip),
      z1: r.z1 + pad + (back ? strip : 0),
    };
    // A plate never runs under a block it does not hold: trim the side that needs the smallest cut.
    const trim = (from: Rect): Rect => {
      let out = from;
      for (const b of blocks.values()) {
        if (holds(region.id, b.node.region)) continue;
        const f = expand(b.rect, pad);
        if (!(out.x0 < f.x1 && f.x0 < out.x1 && out.z0 < f.z1 && f.z0 < out.z1)) continue;
        const cuts: Array<[number, Rect]> = [
          [out.x1 - f.x0, { ...out, x1: f.x0 }],
          [f.x1 - out.x0, { ...out, x0: f.x1 }],
          [out.z1 - f.z0, { ...out, z1: f.z0 }],
          [f.z1 - out.z0, { ...out, z0: f.z1 }],
        ];
        cuts.sort((a, c) => a[0] - c[0]);
        out = cuts[0][1];
      }
      return out;
    };
    const full = rect;
    rect = trim(rect);
    // If the trim ate the name strip, give the plate its strip on the opposite side instead.
    if (portrait && rect.x1 < full.x1 - strip / 2) rect = trim({ ...rect, x0: rect.x0 - strip });
    else if (!portrait && !back && rect.z0 > full.z0 + strip / 2) rect = trim({ ...rect, z1: rect.z1 + strip });
    regionRects.set(region.id, rect);
  }

  // Everything but the plates: what the camera fits (region names are added below).
  let fit: ScreenBox = { ...screen! };
  const placedRegionLabels: ScreenBox[] = [];
  const regions: RegionLayout[] = topo.regions
    .filter((r) => regionRects.has(r.id))
    .sort((a, b) => depth(a.id) - depth(b.id))
    .map((region) => {
      const rect = regionRects.get(region.id)!;
      const topY = PLATE_TOP[region.kind];
      const lw = textWidth({ text: region.label, size: LABEL.region, weight: 500, color: '#000' }) + 0.16;
      // Corner anchor, then slide along the plate edge (world `along`) until clear of component and
      // edge labels, and out of the column of an enclosing plate's name so nested names don't stack.
      // When the first corner stays blocked, the name hangs inside the opposite (far-left) corner.
      // Screen slope of the edge the name runs along: +Z in portrait, +X in landscape.
      const slope = portrait ? Math.abs(U[2] / R[2]) : Math.abs(U[0] / R[0]);
      const rise = slope * (lw + 0.7);
      const anchors: Array<{ box: ScreenBox; along: [number, number]; room: number }> = [];
      if (!portrait && region.kind === 'control') {
        const [sx, sy] = toScreen(rect.x1, topY, rect.z1);
        anchors.push({ box: { x1: sx - 0.7, x0: sx - 0.7 - lw, y1: sy - 0.16, y0: sy - 0.16 - regionLabelH }, along: [-1, 0], room: rect.x1 - rect.x0 });
      } else if (portrait) {
        // Component labels sit left of their blocks, so the right end of the bottom edge is free.
        // That edge rises leftwards, so lift the box by the rise across its width.
        const [sx, sy] = toScreen(rect.x1, topY, rect.z1);
        anchors.push({ box: { x1: sx - 0.7, x0: sx - 0.7 - lw, y0: sy + 0.16 + rise, y1: sy + 0.16 + rise + regionLabelH }, along: [0, -1], room: rect.z1 - rect.z0 });
        // Top-right corner: the top edge rises leftwards, so a box hung below the corner clears it.
        const [tx, ty] = toScreen(rect.x0, topY, rect.z1);
        anchors.push({ box: { x1: tx - 0.7, x0: tx - 0.7 - lw, y1: ty - 0.16, y0: ty - 0.16 - regionLabelH }, along: [0, -1], room: rect.z1 - rect.z0 });
      } else {
        const [sx, sy] = toScreen(rect.x0, topY, rect.z0);
        anchors.push({ box: { x0: sx + 0.7, x1: sx + 0.7 + lw, y0: sy + 0.16, y1: sy + 0.16 + regionLabelH }, along: [1, 0], room: rect.x1 - rect.x0 });
        // Back-left corner: the back edge falls rightwards, so drop the box by that fall.
        const [bx, by] = toScreen(rect.x0, topY, rect.z1);
        anchors.push({ box: { x0: bx + 0.7, x1: bx + 0.7 + lw, y1: by - 0.16 - rise, y0: by - 0.16 - rise - regionLabelH }, along: [1, 0], room: rect.x1 - rect.x0 });
      }
      const [ox, oy] = toScreen(0, 0, 0);
      const column = (r: ScreenBox): ScreenBox => ({ x0: r.x0 - 0.5, x1: r.x1 + 0.5, y0: r.y0 - 2.5, y1: r.y1 + 2.5 });
      const hits = (b: ScreenBox) =>
        nodeLabels.some((l) => overlaps(b, l)) ||
        edgeLabels.some((l) => overlaps(b, l)) ||
        silhouettes.some((s) => overlaps(b, s)) ||
        placedRegionLabels.some((r) => overlaps(b, column(r)));
      let box = anchors[0].box;
      for (const anchor of anchors) {
        const [ax, ay] = toScreen(anchor.along[0], 0, anchor.along[1]);
        const free = anchor.room * Math.abs(ax - ox) - lw - 1.4;
        let b = anchor.box;
        for (let t = 0; t <= free && hits(b); t += 0.4) {
          const k = 0.4 / Math.abs(ax - ox);
          b = { x0: b.x0 + (ax - ox) * k, x1: b.x1 + (ax - ox) * k, y0: b.y0 + (ay - oy) * k, y1: b.y1 + (ay - oy) * k };
        }
        if (!hits(b)) {
          box = b;
          break;
        }
      }
      placedRegionLabels.push(box);
      fit = boxUnion(fit, box);
      for (const [x, z] of [
        [rect.x0, rect.z0],
        [rect.x1, rect.z0],
        [rect.x1, rect.z1],
        [rect.x0, rect.z1],
      ]) {
        const p = toScreen(x, 0, z);
        grow(p[0], p[1]);
      }
      return { region, rect, topY, label: place(box) };
    });

  if (portrait && spine) {
    // Phones fit the request path; the rest pans (labels not wholly on screen are hidden).
    fit = spine;
  }

  return { blocks, edges, regions, screen: screen!, fit };
}

/** Pairs of labels that overlap: component labels with each other and with edge labels. */
export function labelCollisions(layout: Layout): number {
  const nodes = [...layout.blocks.values()].map((b) => b.label.box);
  let n = 0;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) if (overlaps(nodes[i], nodes[j])) n++;
    for (const e of layout.edges) if (overlaps(nodes[i], e.label.box)) n++;
  }
  return n;
}

/** Deepest region plate under a point, or null for bare ground. */
export function plateAt(layout: Layout, x: number, z: number): RegionLayout | null {
  let best: RegionLayout | null = null;
  for (const r of layout.regions) {
    if (x >= r.rect.x0 && x <= r.rect.x1 && z >= r.rect.z0 && z <= r.rect.z1 && (!best || r.topY >= best.topY)) best = r;
  }
  return best;
}
