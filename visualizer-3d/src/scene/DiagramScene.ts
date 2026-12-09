import { Engine } from '@babylonjs/core/Engines/engine';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Scene } from '@babylonjs/core/scene';
// Side effects: thin instances on Mesh, ray picking on Scene.
import '@babylonjs/core/Meshes/thinInstanceMesh';
import '@babylonjs/core/Culling/ray';
import type { EngineState, FlowPathDef, NodeState } from '../engine/types';
import type { StageTopology, TopoNode } from '../model/topology';
import { mixHex, type Palette } from '../theme/palette';
import { FlatBuilder, hexRgb, paintByNormal, shadedBox, unlitMaterial, wireCube } from './geometry';
import { IsoCamera, type Insets, type ScreenBox } from './IsoCamera';
import { type LabelLine, ScreenLabel } from './labels';
import {
  type BlockLayout,
  buildLayout,
  EDGE_Y,
  LABEL,
  type Layout,
  labelCollisions,
  labelOptions,
  plateAt,
  POD,
  SMALLEST_LABEL,
  setLabelOptions,
  staticLabelLines,
} from './layout';
import { groundAt, orientation, setOrientation, toScreen } from './projection';

const CAP_PODS = 160;
const CAP_TICKS = 1280;
const CAP_DOTS = 900;
const CAP_SIGNALS = 96;
const CAP_TOKENS = 480;
/** Edge, protocol and region names never render below this many CSS pixels. */
const MIN_LABEL_PX = 11;
/** Labels grow at most this much over their base size to meet MIN_LABEL_PX. */
const MAX_LABEL_SCALE = 2;
const DOT_SPEED = 7;
const SIGNAL_SPEED = 5;
const TOKEN_STEP = 0.34;

interface Instanced {
  mesh: Mesh;
  matrices: Float32Array;
  colors: Float32Array;
  count: number;
}

interface PathGeom {
  kind: FlowPathDef['kind'];
  edges: Int16Array;
  reverse: Uint8Array;
  /** Cumulative path length at the start of each hop, plus the total. */
  starts: Float32Array;
  total: number;
}

interface NodeVisual {
  block: BlockLayout;
  body: Mesh;
  lid: Mesh;
  label: ScreenLabel;
  staticLines: LabelLine[];
  ringSaturated: Mesh;
  ringFailing: Mesh;
  ringSelected: Mesh;
  role: string;
  tickEmpty: string;
  plate: string;
  /** Incoming data edge used to lay out queue tokens. */
  queueEdge: number;
  hidden: boolean;
}

function writeTranslation(buf: Float32Array, i: number, x: number, y: number, z: number, s = 1): void {
  const o = i * 16;
  buf[o] = s;
  buf[o + 1] = 0;
  buf[o + 2] = 0;
  buf[o + 3] = 0;
  buf[o + 4] = 0;
  buf[o + 5] = s;
  buf[o + 6] = 0;
  buf[o + 7] = 0;
  buf[o + 8] = 0;
  buf[o + 9] = 0;
  buf[o + 10] = s;
  buf[o + 11] = 0;
  buf[o + 12] = x;
  buf[o + 13] = y;
  buf[o + 14] = z;
  buf[o + 15] = 1;
}

function writeColor(buf: Float32Array, i: number, rgb: readonly number[]): void {
  const o = i * 4;
  buf[o] = rgb[0];
  buf[o + 1] = rgb[1];
  buf[o + 2] = rgb[2];
  buf[o + 3] = 1;
}

export interface FitRequest {
  /** Free area before overlays are considered (CSS px). */
  base: Insets;
  /** Overlay rectangles that must not cover a block or a label. */
  obstacles: readonly DOMRect[];
  /** Clean embed: drop the detail lines before growing labels. */
  clean: boolean;
}

export interface SceneCallbacks {
  onPick: (nodeId: string | null) => void;
}

export class DiagramScene {
  readonly engine: Engine;
  readonly scene: Scene;
  readonly iso: IsoCamera;

  private root: TransformNode | null = null;
  private layout!: Layout;
  private topo!: StageTopology;
  private palette!: Palette;
  private flowPaths: readonly FlowPathDef[] = [];
  private matVC!: StandardMaterial;
  private matInst!: StandardMaterial;
  private readonly visuals = new Map<string, NodeVisual>();
  private edgeLabels: ScreenLabel[] = [];
  private regionLabels: ScreenLabel[] = [];
  /** Every label with its screen box, for hiding labels cut by the canvas edge. */
  private clipTargets: Array<{ mesh: Mesh; box: ScreenBox }> = [];
  private paths: PathGeom[] = [];
  private edgeMesh: Mesh | null = null;

  private pods!: Instanced;
  private frames!: Instanced;
  private ticks!: Instanced;
  private dots!: Instanced;
  private signals!: Instanced;
  private tokens!: Instanced;

  // Live dots
  private readonly dotPath = new Int16Array(CAP_DOTS);
  private readonly dotS = new Float32Array(CAP_DOTS);
  private dotN = 0;
  private readonly sigPath = new Int16Array(CAP_SIGNALS);
  private readonly sigS = new Float32Array(CAP_SIGNALS);
  private sigN = 0;
  private dotColors: Record<FlowPathDef['kind'], number[]> = { request: [0, 0, 0], response: [0, 0, 0], signal: [0, 0, 0] };

  private selected: string | null = null;
  private solo: string | null = null;
  private reducedMotion = false;
  private ecoMode = true;
  private renderPaused = false;
  private exporting = false;
  /** Export only: the CSS-pixel frame and render scale the layout is planned for, instead of the canvas. */
  private view: { w: number; h: number; scale: number } | null = null;
  /** The fit the current build was planned for, restored after an export. */
  private fitReq: FitRequest | null = null;
  private lastState: EngineState | null = null;
  private lastFrameMs = 0;
  private lastVersion = -1;
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: SceneCallbacks,
  ) {
    this.engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: false, antialias: true }, false);
    this.engine.setHardwareScalingLevel(1 / Math.min(2, window.devicePixelRatio || 1));
    this.scene = new Scene(this.engine);
    this.scene.skipPointerMovePicking = true;
    this.scene.skipFrustumClipping = true;
    this.iso = new IsoCamera(this.scene);
    this.scene.activeCamera = this.iso.camera;
    this.bindInput();
    window.addEventListener('resize', this.handleResize);
  }

  // -------------------------------------------------------------------------------------
  // Build
  // -------------------------------------------------------------------------------------

  build(topo: StageTopology, paths: readonly FlowPathDef[], palette: Palette, fit: FitRequest): void {
    this.topo = topo;
    this.palette = palette;
    this.flowPaths = paths;
    this.disposeStage();
    this.planLayout(fit);

    const scene = this.scene;
    const p = palette;
    const root = new TransformNode('stage', scene);
    this.root = root;
    scene.clearColor = Color4.FromHexString(`${p.ground}ff`);
    this.matVC = unlitMaterial('vc', scene);
    this.matInst = unlitMaterial('inst', scene);
    const renderScale = this.view?.scale ?? Math.min(2, window.devicePixelRatio || 1);
    const ppu = Math.max(60, Math.min(200, Math.round(this.iso.pixelsPerUnit * renderScale * 1.6)));
    const L = this.layout;

    // Ground grid well past any frame, so it never ends inside the view.
    let gx0 = Infinity;
    let gx1 = -Infinity;
    let gz0 = Infinity;
    let gz1 = -Infinity;
    for (const r of [...L.regions.map((x) => x.rect), ...[...L.blocks.values()].map((x) => x.rect)]) {
      gx0 = Math.min(gx0, Math.floor(r.x0) - 40);
      gx1 = Math.max(gx1, Math.ceil(r.x1) + 40);
      gz0 = Math.min(gz0, Math.floor(r.z0) - 40);
      gz1 = Math.max(gz1, Math.ceil(r.z1) + 40);
    }
    const grid = new FlatBuilder();
    for (let x = gx0; x <= gx1; x++) grid.segment([x, gz0], [x, gz1], 0.022, 0.002, p.grid, false);
    for (let z = gz0; z <= gz1; z++) grid.segment([gx0, z], [gx1, z], 0.022, 0.002, p.grid, false);
    this.adopt(grid.build('grid', scene, this.matVC));

    // Region plates
    const lines = new FlatBuilder();
    for (const r of L.regions) {
      const { x0, z0, x1, z1 } = r.rect;
      const plate = shadedBox(
        `plate-${r.region.id}`,
        scene,
        { w: x1 - x0, h: r.topY, d: z1 - z0 },
        { top: p.plate[r.region.kind], front: p.plateSide, right: p.plateSide },
        this.matVC,
      );
      plate.position.set((x0 + x1) / 2, r.topY / 2, (z0 + z1) / 2);
      plate.isPickable = false;
      this.adopt(plate);
      lines.rectOutline(x0, z0, x1, z1, 0.035, r.topY + 0.003, p.plateBorder);
      const lb = r.label.box;
      const label = new ScreenLabel(scene, `rl-${r.region.id}`, lb.x1 - lb.x0, lb.y1 - lb.y0, ppu, r.label.ground);
      label.draw([{ text: r.region.label, size: LABEL.region, weight: 500, color: p.muted }], p.plate[r.region.kind]);
      label.mesh.parent = root;
      this.regionLabels.push(label);
      this.clipTargets.push({ mesh: label.mesh, box: lb });
    }
    this.adopt(lines.build('plate-lines', scene, this.matVC));

    // Edges
    const edges = new FlatBuilder();
    for (const e of L.edges) {
      const color = e.edge.kind === 'data' ? p.edge.data : p.edge.control;
      const pts = e.pts.slice();
      const n = pts.length;
      const last = pts[n - 1];
      const prev = pts[n - 2];
      const dx = last[0] - prev[0];
      const dz = last[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      const arrowLen = 0.42;
      pts[n - 1] = [last[0] - (dx / len) * arrowLen * 0.85, last[1] - (dz / len) * arrowLen * 0.85];
      if (e.edge.kind === 'data') edges.polyline(pts, 0.075, EDGE_Y, color);
      else edges.dashed(pts, 0.06, EDGE_Y, color, 0.3, 0.2);
      edges.arrow(last, dx, dz, arrowLen, 0.38, EDGE_Y + 0.001, color);

      const lb = e.label.box;
      const plate = plateAt(L, e.label.ground[0], e.label.ground[1]);
      const label = new ScreenLabel(scene, `el-${e.edge.id}`, lb.x1 - lb.x0, lb.y1 - lb.y0, ppu, e.label.ground);
      label.draw([{ ...e.label.line, color: p.muted }], plate ? p.plate[plate.region.kind] : p.ground);
      label.mesh.parent = root;
      this.edgeLabels.push(label);
      this.clipTargets.push({ mesh: label.mesh, box: lb });
    }
    this.edgeMesh = edges.build('edges', scene, this.matVC);
    this.adopt(this.edgeMesh);

    // Blocks
    for (const node of topo.nodes) this.buildNode(node, ppu);

    // Instanced dynamic geometry
    const podBox = CreateBox('pod', { size: POD.size }, scene);
    paintByNormal(podBox, { top: '#ffffff', front: '#dfe3e8', right: '#c3cad3' });
    podBox.material = this.matInst;
    this.pods = this.instanced(podBox, CAP_PODS);
    this.frames = this.instanced(wireCube('pod-frame', scene, POD.size + 0.01, 0.045, this.matInst), CAP_PODS);
    const tick = CreateBox('tick', { width: 0.09, height: 0.03, depth: 0.09 }, scene);
    paintByNormal(tick, { top: '#ffffff', front: '#ffffff', right: '#ffffff' });
    tick.material = this.matInst;
    this.ticks = this.instanced(tick, CAP_TICKS);
    const dot = CreateCylinder('dot', { diameter: 0.27, height: 0.06, tessellation: 18 }, scene);
    paintByNormal(dot, { top: '#ffffff', front: '#ffffff', right: '#ffffff' });
    dot.material = this.matInst;
    this.dots = this.instanced(dot, CAP_DOTS);
    const sig = CreateTorus('signal', { diameter: 0.26, thickness: 0.07, tessellation: 18 }, scene);
    paintByNormal(sig, { top: '#ffffff', front: '#ffffff', right: '#ffffff' });
    sig.material = this.matInst;
    this.signals = this.instanced(sig, CAP_SIGNALS);
    const token = CreateBox('token', { width: 0.22, height: 0.12, depth: 0.22 }, scene);
    paintByNormal(token, { top: '#ffffff', front: '#d9dee4', right: '#bcc4cd' });
    token.material = this.matInst;
    this.tokens = this.instanced(token, CAP_TOKENS);

    this.dotColors = { request: hexRgb(p.dot.request), response: hexRgb(p.dot.response), signal: hexRgb(p.dot.signal) };

    // Flow paths
    this.paths = paths.map((def) => {
      const n = def.hops.length;
      const edgesIdx = new Int16Array(n);
      const reverse = new Uint8Array(n);
      const starts = new Float32Array(n + 1);
      let acc = 0;
      def.hops.forEach((h, i) => {
        edgesIdx[i] = h.edge;
        reverse[i] = h.reverse ? 1 : 0;
        starts[i] = acc;
        acc += L.edges[h.edge].length;
      });
      starts[n] = acc;
      return { kind: def.kind, edges: edgesIdx, reverse, starts, total: acc };
    });
    this.dotN = 0;
    this.sigN = 0;
    this.lastVersion = -1;

    this.matVC.freeze();
    for (const m of root.getChildMeshes()) m.freezeWorldMatrix();
    this.applySolo();
  }

  private buildNode(node: TopoNode, ppu: number): void {
    const p = this.palette;
    const L = this.layout;
    const block = L.blocks.get(node.id)!;
    const plateHere = plateAt(L, block.cx, block.cz);
    const plateColor = plateHere ? p.plate[plateHere.region.kind] : p.ground;
    const fade = (hex: string) => (node.used ? hex : mixHex(hex, plateColor, p.dim));
    const { x0, z0, x1, z1 } = block.rect;
    const w = x1 - x0;
    const d = z1 - z0;
    const bodyH = block.topY - 0.08;
    const role = p.role[node.role];

    const body = shadedBox(`body-${node.id}`, this.scene, { w, h: bodyH, d }, { top: fade(p.body[0]), front: fade(p.body[1]), right: fade(p.body[2]) }, this.matVC);
    body.position.set(block.cx, bodyH / 2, block.cz);
    body.metadata = { nodeId: node.id };
    this.adopt(body);
    const lid = shadedBox(`lid-${node.id}`, this.scene, { w, h: 0.08, d }, { top: fade(p.roleTint[node.role]), front: fade(role), right: fade(mixHex(role, '#000000', 0.12)) }, this.matVC);
    lid.position.set(block.cx, bodyH + 0.04, block.cz);
    lid.metadata = { nodeId: node.id };
    this.adopt(lid);

    const deco = new FlatBuilder();
    if (node.kind === 'controller') deco.rectOutline(x0 + 0.14, z0 + 0.14, x1 - 0.14, z1 - 0.14, 0.05, block.topY + 0.004, fade(role), { dash: 0.22, gap: 0.14 });
    if (node.kind === 'stream') {
      // Stream entries drawn as a row of slots on the lid.
      for (let i = 0; i < 6; i++) deco.rect(x0 + 0.3 + i * 0.38, block.cz - 0.18, x0 + 0.6 + i * 0.38, block.cz + 0.18, block.topY + 0.004, fade(mixHex(p.roleTint[node.role], role, 0.35)));
    }
    if (!deco.empty) this.adopt(deco.build(`deco-${node.id}`, this.scene, this.matVC), node.id);

    const ring = (name: string, pad: number, width: number, color: string) => {
      const fb = new FlatBuilder();
      fb.rectOutline(x0 - pad, z0 - pad, x1 + pad, z1 + pad, width, block.baseY + 0.006, color);
      const m = fb.build(name, this.scene, this.matVC);
      m.setEnabled(false);
      this.adopt(m, node.id);
      return m;
    };

    const lb = block.label.box;
    const label = new ScreenLabel(this.scene, `nl-${node.id}`, lb.x1 - lb.x0, lb.y1 - lb.y0, ppu, block.label.ground);
    label.mesh.parent = this.root;
    label.mesh.metadata = { nodeId: node.id, group: 'node' };
    this.clipTargets.push({ mesh: label.mesh, box: lb });
    const labelPlate = plateAt(L, block.label.ground[0], block.label.ground[1]);
    const labelBg = labelPlate ? p.plate[labelPlate.region.kind] : p.ground;
    // Unused components dim their block; the text stays at muted ink so it keeps AA contrast.
    const staticLines = staticLabelLines(node, node.used ? p.ink : p.muted, p.muted, p.name);

    const queueEdge = L.edges.findIndex((e) => e.edge.to === node.id && e.edge.kind === 'data' && e.edge.from !== 'users');
    const queueEdgeAny = queueEdge >= 0 ? queueEdge : L.edges.findIndex((e) => e.edge.to === node.id && e.edge.kind === 'data');

    const visual: NodeVisual = {
      block,
      body,
      lid,
      label,
      staticLines,
      ringSaturated: ring(`ring-s-${node.id}`, 0.2, 0.1, p.status.saturated),
      ringFailing: ring(`ring-f-${node.id}`, 0.2, 0.1, p.status.failing),
      ringSelected: ring(`ring-sel-${node.id}`, 0.4, 0.06, p.focus),
      role: fade(role),
      tickEmpty: mixHex(role, p.name === 'light' ? '#000000' : '#ffffff', 0.32),
      plate: labelBg,
      queueEdge: queueEdgeAny,
      hidden: false,
    };
    label.draw([...staticLines, { text: node.used ? '' : node.unusedNote ?? '', size: LABEL.state, weight: 500, color: p.muted }], labelBg);
    this.visuals.set(node.id, visual);
  }

  private adopt(mesh: Mesh, nodeId?: string): void {
    mesh.parent = this.root;
    if (nodeId) mesh.metadata = { ...(mesh.metadata ?? {}), nodeId, group: 'node' };
    if (mesh.isPickable && !mesh.metadata?.nodeId) mesh.isPickable = false;
  }

  private instanced(mesh: Mesh, cap: number): Instanced {
    const matrices = new Float32Array(cap * 16);
    const colors = new Float32Array(cap * 4);
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, false);
    mesh.thinInstanceSetBuffer('color', colors, 4, false);
    mesh.thinInstanceCount = 0;
    mesh.isVisible = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.isPickable = false;
    mesh.parent = this.root;
    return { mesh, matrices, colors, count: 0 };
  }

  private disposeStage(): void {
    for (const v of this.visuals.values()) v.label.dispose();
    for (const l of this.edgeLabels) l.dispose();
    for (const l of this.regionLabels) l.dispose();
    this.visuals.clear();
    this.edgeLabels = [];
    this.regionLabels = [];
    this.clipTargets = [];
    if (this.root) {
      this.root.dispose(false, true);
      this.root = null;
    }
    this.matVC?.dispose();
    this.matInst?.dispose();
  }

  // -------------------------------------------------------------------------------------
  // Per-frame update
  // -------------------------------------------------------------------------------------

  /** Queue a dot along a flow path (from the engine). */
  spawn(path: number): void {
    const g = this.paths[path];
    if (!g || this.reducedMotion || this.solo) return;
    if (g.kind === 'signal') {
      if (this.sigN >= CAP_SIGNALS) return;
      this.sigPath[this.sigN] = path;
      this.sigS[this.sigN] = 0;
      this.sigN++;
      return;
    }
    if (this.dotN >= CAP_DOTS) return;
    this.dotPath[this.dotN] = path;
    this.dotS[this.dotN] = -Math.random() * 0.4;
    this.dotN++;
  }

  private pointOnPath(g: PathGeom, s: number, out: { x: number; z: number }): void {
    let hop = 0;
    while (hop < g.edges.length - 1 && s >= g.starts[hop + 1]) hop++;
    const e = this.layout.edges[g.edges[hop]];
    let d = s - g.starts[hop];
    if (g.reverse[hop]) d = e.length - d;
    d = Math.max(0, Math.min(e.length, d));
    let i = 0;
    while (i < e.pts.length - 2 && e.cum[i + 1] < d) i++;
    const segLen = e.cum[i + 1] - e.cum[i] || 1;
    const t = (d - e.cum[i]) / segLen;
    out.x = e.pts[i][0] + (e.pts[i + 1][0] - e.pts[i][0]) * t;
    out.z = e.pts[i][1] + (e.pts[i + 1][1] - e.pts[i][1]) * t;
  }

  private readonly tmp = { x: 0, z: 0 };

  update(dt: number, state: EngineState): void {
    this.lastState = state;
    // Dots
    const dots = this.dots;
    let w = 0;
    for (let i = 0; i < this.dotN; i++) {
      const g = this.paths[this.dotPath[i]];
      const s = this.dotS[i] + dt * DOT_SPEED;
      if (s >= g.total) continue;
      this.dotPath[w] = this.dotPath[i];
      this.dotS[w] = s;
      w++;
    }
    this.dotN = w;
    let shown = 0;
    for (let i = 0; i < this.dotN; i++) {
      if (this.dotS[i] < 0) continue;
      const g = this.paths[this.dotPath[i]];
      this.pointOnPath(g, this.dotS[i], this.tmp);
      writeTranslation(dots.matrices, shown, this.tmp.x, EDGE_Y + 0.05, this.tmp.z);
      writeColor(dots.colors, shown, this.dotColors[g.kind]);
      shown++;
    }
    this.commit(dots, shown);

    const sigs = this.signals;
    w = 0;
    for (let i = 0; i < this.sigN; i++) {
      const g = this.paths[this.sigPath[i]];
      const s = this.sigS[i] + dt * SIGNAL_SPEED;
      if (s >= g.total) continue;
      this.sigPath[w] = this.sigPath[i];
      this.sigS[w] = s;
      w++;
    }
    this.sigN = w;
    for (let i = 0; i < this.sigN; i++) {
      this.pointOnPath(this.paths[this.sigPath[i]], this.sigS[i], this.tmp);
      writeTranslation(sigs.matrices, i, this.tmp.x, EDGE_Y + 0.05, this.tmp.z);
      writeColor(sigs.colors, i, this.dotColors.signal);
    }
    this.commit(sigs, this.sigN);

    // Pods, ticks, tokens, rings, labels
    this.updateNodes(state);
  }

  private commit(inst: Instanced, n: number): void {
    inst.mesh.thinInstanceCount = n;
    // A thin-instanced mesh with no instances would compile a non-instanced shader variant.
    inst.mesh.isVisible = n > 0;
    if (n > 0 || inst.count > 0) {
      inst.mesh.thinInstanceBufferUpdated('matrix');
      inst.mesh.thinInstanceBufferUpdated('color');
    }
    inst.count = n;
  }

  private updateNodes(state: EngineState): void {
    const p = this.palette;
    const pending = hexRgb(p.podPending);
    const busyTick = hexRgb(p.tickBusy);
    let nPods = 0;
    let nFrames = 0;
    let nTicks = 0;
    let nTokens = 0;
    const refreshLabels = state.version !== this.lastVersion;
    this.lastVersion = state.version;

    for (const v of this.visuals.values()) {
      if (v.hidden) continue;
      const ns: NodeState | undefined = state.nodes.get(v.block.node.id);
      if (!ns) continue;
      const node = v.block.node;
      const grid = v.block.pods;

      if (grid && ns.pods.length > 0) {
        const roleRgb = hexRgb(v.role);
        const frameRgb = hexRgb(mixHex(v.role, p.name === 'light' ? '#000000' : '#ffffff', 0.35));
        const plateRgb = hexRgb(v.plate);
        const emptyRgb = hexRgb(v.tickEmpty);
        const slots = node.slotsPerPod ?? 0;
        const tickCols = slots <= 4 ? slots : Math.ceil(slots / 2);
        const tickRows = slots <= 4 ? 1 : 2;
        const max = grid.cols * grid.rows;
        for (const pod of ns.pods) {
          const slot = pod.slot;
          if (slot >= max) continue;
          const col = slot % grid.cols;
          const row = Math.floor(slot / grid.cols);
          const x = v.block.cx - ((grid.cols - 1) * POD.pitch) / 2 + col * POD.pitch;
          const z = v.block.cz + ((grid.rows - 1) * POD.pitch) / 2 - row * POD.pitch;
          const y = v.block.topY + POD.size / 2;
          if (pod.phase === 'Running' || pod.phase === 'Terminating') {
            // Stopping pods stay solid and half faded (starting pods are wire frames), never fading
            // so far that only their shaded sides remain and read as an outline.
            const fadeT = pod.phase === 'Terminating' ? 0.45 + pod.progress * 0.15 : 0;
            const c0 = roleRgb[0] + (plateRgb[0] - roleRgb[0]) * fadeT;
            const c1 = roleRgb[1] + (plateRgb[1] - roleRgb[1]) * fadeT;
            const c2 = roleRgb[2] + (plateRgb[2] - roleRgb[2]) * fadeT;
            if (nPods < CAP_PODS) {
              writeTranslation(this.pods.matrices, nPods, x, y, z);
              const o = nPods * 4;
              this.pods.colors[o] = c0;
              this.pods.colors[o + 1] = c1;
              this.pods.colors[o + 2] = c2;
              this.pods.colors[o + 3] = 1;
              nPods++;
            }
            if (pod.phase === 'Running' && slots > 0) {
              for (let k = 0; k < slots && nTicks < CAP_TICKS; k++) {
                const tc = k % tickCols;
                const tr = Math.floor(k / tickCols);
                const tx = x - ((tickCols - 1) * 0.115) / 2 + tc * 0.115;
                const tz = z + ((tickRows - 1) * 0.13) / 2 - tr * 0.13;
                writeTranslation(this.ticks.matrices, nTicks, tx, y + POD.size / 2 + 0.012, tz);
                writeColor(this.ticks.colors, nTicks, k < pod.busy ? busyTick : emptyRgb);
                nTicks++;
              }
            }
          } else if (nFrames < CAP_PODS) {
            writeTranslation(this.frames.matrices, nFrames, x, y, z);
            writeColor(this.frames.colors, nFrames, pod.phase === 'Pending' ? pending : frameRgb);
            nFrames++;
          }
        }
      }

      // Queue tokens along the incoming data edge, back from the arrowhead.
      if (ns.waiting > 0 && v.queueEdge >= 0) {
        const e = this.layout.edges[v.queueEdge];
        const pts = e.pts;
        const end = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        const segLen = Math.hypot(end[0] - prev[0], end[1] - prev[1]) || 1;
        const ux = (end[0] - prev[0]) / segLen;
        const uz = (end[1] - prev[1]) / segLen;
        const perRow = 3;
        const maxCols = Math.max(1, Math.floor((segLen - 0.7) / TOKEN_STEP));
        const count = Math.min(ns.waiting, maxCols * perRow);
        const colorHex = ns.status === 'failing' ? p.status.failing : ns.status === 'saturated' ? p.status.saturated : p.token;
        const rgb = hexRgb(colorHex);
        for (let k = 0; k < count && nTokens < CAP_TOKENS; k++) {
          const c = Math.floor(k / perRow);
          const r = -(0.24 + (k % perRow) * 0.28);
          const along = 0.75 + c * TOKEN_STEP;
          const tx = end[0] - ux * along - uz * r;
          const tz = end[1] - uz * along + ux * r;
          writeTranslation(this.tokens.matrices, nTokens, tx, EDGE_Y + 0.06, tz);
          writeColor(this.tokens.colors, nTokens, rgb);
          nTokens++;
        }
      }

      v.ringSaturated.setEnabled(ns.status === 'saturated');
      v.ringFailing.setEnabled(ns.status === 'failing');
      v.ringSelected.setEnabled(this.selected === node.id);

      if (refreshLabels) {
        const color = ns.status === 'failing' ? p.statusText.failing : ns.status === 'saturated' ? p.statusText.saturated : node.used ? p.ink : p.muted;
        v.label.draw([...v.staticLines, { text: ns.note, size: LABEL.state, weight: 500, color }], v.plate);
      }
    }
    this.commit(this.pods, nPods);
    this.commit(this.frames, nFrames);
    this.commit(this.ticks, nTicks);
    this.commit(this.tokens, nTokens);
  }

  // -------------------------------------------------------------------------------------
  // Interaction
  // -------------------------------------------------------------------------------------

  private bindInput(): void {
    const c = this.canvas;
    const pointers = new Map<number, { x: number; y: number }>();
    let downAt: { x: number; y: number } | null = null;
    let moved = false;
    let pinchDist = 0;

    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pointers.size === 1) {
        downAt = { x: e.offsetX, y: e.offsetY };
        moved = false;
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        moved = true;
      }
    });
    c.addEventListener('pointermove', (e) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) {
        const hit = this.pickAt(e.offsetX, e.offsetY);
        c.style.cursor = hit ? 'pointer' : 'grab';
        return;
      }
      const cur = { x: e.offsetX, y: e.offsetY };
      if (pointers.size === 2) {
        pointers.set(e.pointerId, cur);
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist > 0) this.iso.zoomAt(dist / pinchDist, (a.x + b.x) / 2, (a.y + b.y) / 2);
        pinchDist = dist;
        return;
      }
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      pointers.set(e.pointerId, cur);
      if (downAt && Math.hypot(cur.x - downAt.x, cur.y - downAt.y) > 5) moved = true;
      if (moved) {
        c.style.cursor = 'grabbing';
        this.iso.panBy(dx, dy);
      }
    });
    const end = (e: PointerEvent) => {
      const had = pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchDist = 0;
      if (had && pointers.size === 0) {
        if (!moved && downAt && e.type === 'pointerup') this.callbacks.onPick(this.pickAt(e.offsetX, e.offsetY));
        downAt = null;
        c.style.cursor = 'grab';
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.iso.zoomAt(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY);
      },
      { passive: false },
    );
    c.addEventListener('dblclick', () => this.iso.fit());
  }

  private pickAt(x: number, y: number): string | null {
    const hit = this.scene.pick(x, y, (m) => Boolean(m.metadata?.nodeId) && m.isEnabled() && m.isPickable);
    return (hit?.pickedMesh?.metadata?.nodeId as string | undefined) ?? null;
  }

  setSelected(id: string | null): void {
    this.selected = id;
    for (const [nid, v] of this.visuals) v.ringSelected.setEnabled(nid === id);
  }

  setSolo(id: string | null): void {
    this.solo = id;
    this.applySolo();
  }

  private applySolo(): void {
    if (!this.root) return;
    const solo = this.solo;
    for (const v of this.visuals.values()) v.hidden = solo !== null && v.block.node.id !== solo;
    for (const m of this.root.getChildMeshes()) {
      const nid = m.metadata?.nodeId as string | undefined;
      if (nid) m.setEnabled(solo === null || nid === solo);
    }
    for (const v of this.visuals.values()) {
      v.ringSaturated.setEnabled(false);
      v.ringFailing.setEnabled(false);
      v.ringSelected.setEnabled(!v.hidden && this.selected === v.block.node.id);
    }
    this.edgeMesh?.setEnabled(solo === null);
    for (const l of this.edgeLabels) l.mesh.setEnabled(solo === null);
    if (solo) {
      this.dotN = 0;
      this.sigN = 0;
    }
    this.lastVersion = -1;
  }

  focusNode(id: string, zoom = 2.2): void {
    const b = this.layout.blocks.get(id);
    if (!b) return;
    const box = { ...b.label.box };
    for (const [x, z] of [
      [b.rect.x0, b.rect.z0],
      [b.rect.x1, b.rect.z1],
    ]) {
      const [sx, sy] = toScreen(x, b.topY, z);
      box.x0 = Math.min(box.x0, sx);
      box.x1 = Math.max(box.x1, sx);
      box.y0 = Math.min(box.y0, sy);
      box.y1 = Math.max(box.y1, sy);
    }
    this.iso.focus(box, zoom);
  }

  /**
   * Lay out the stage and fit the camera, aiming for labels of at least MIN_LABEL_PX on screen.
   * A clean embed first drops the detail lines; then labels grow in small steps for as long as no
   * two component labels start to collide. Where neither is enough, labels stay smaller.
   */
  private planLayout(fit: FitRequest): void {
    this.fitReq = fit;
    const apply = (scale: number, details: boolean): number => {
      setLabelOptions(scale, details);
      this.layout = buildLayout(this.topo);
      this.iso.setContent(this.layout.fit, this.layout.screen);
      this.fitClear(fit.base, fit.obstacles);
      return (SMALLEST_LABEL * scale) / this.iso.scale;
    };
    let details = true;
    let px = apply(1, true);
    if (px < MIN_LABEL_PX && fit.clean) {
      details = false;
      px = apply(1, false);
    }
    const collisions = labelCollisions(this.layout);
    let scale = 1;
    while (px < MIN_LABEL_PX - 0.05 && scale < MAX_LABEL_SCALE) {
      const next = Math.min(MAX_LABEL_SCALE, Math.round((scale + 0.05) * 100) / 100);
      const nextPx = apply(next, details);
      if (labelCollisions(this.layout) > collisions) {
        apply(scale, details);
        return;
      }
      scale = next;
      px = nextPx;
    }
  }

  /** Re-fit after a resize or overlay change; rebuilds when the label size or detail lines change. */
  refit(fit: FitRequest): void {
    const before = labelOptions();
    this.planLayout(fit);
    const after = labelOptions();
    if (after.scale !== before.scale || after.details !== before.details) {
      const selected = this.selected;
      this.build(this.topo, this.flowPaths, this.palette, fit);
      this.setSelected(selected);
    }
  }

  /**
   * Fit the diagram into the canvas with `base` insets, then grow the insets until no
   * overlay rectangle (CSS px, viewport coordinates) covers a block or a label.
   */
  private fitClear(base: Insets, obstacles: readonly DOMRect[]): void {
    const w = this.view?.w ?? this.canvas.clientWidth;
    const h = this.view?.h ?? this.canvas.clientHeight;
    const origin = this.canvas.getBoundingClientRect();
    const ins = { ...base };
    const shapes = [...this.layout.blocks.values()].map((b) => b.rect);
    const outside = [
      ...[...this.layout.blocks.values()].map((b) => b.label.box),
      ...this.layout.edges.map((e) => e.label.box),
      ...this.layout.regions.map((r) => r.label.box),
    ];
    const toPx = (sx: number, sy: number) => {
      const [x, z] = groundAt(sx, sy);
      return this.iso.worldToScreen(x, 0, z);
    };
    const boxes = obstacles.map((o) => ({ x0: o.left - origin.left - 6, y0: o.top - origin.top - 6, x1: o.right - origin.left + 6, y1: o.bottom - origin.top + 6 }));
    for (let iter = 0; iter < 60; iter++) {
      this.iso.setViewport(w, h, ins);
      const hit = boxes.find(
        (bx) =>
          shapes.some((s) => this.shapeHits(s, bx)) ||
          outside.some((l) => {
            const [ax, ay] = toPx(l.x0, l.y1);
            const [bx2, by] = toPx(l.x1, l.y0);
            return !(bx2 < bx.x0 || ax > bx.x1 || by < bx.y0 || ay > bx.y1);
          }),
      );
      if (!hit) break;
      // Grow the inset on the viewport edge the obstacle hugs; wide bars push top/bottom.
      const gaps = { top: hit.y0, bottom: h - hit.y1, left: hit.x0, right: w - hit.x1 };
      const flat = hit.x1 - hit.x0 > hit.y1 - hit.y0;
      const vertical = Math.min(gaps.top, gaps.bottom);
      const horizontal = Math.min(gaps.left, gaps.right);
      if (vertical < horizontal || (vertical === horizontal && flat)) {
        if (gaps.top <= gaps.bottom) ins.top += 8;
        else ins.bottom += 8;
      } else if (gaps.left <= gaps.right) ins.left += 8;
      else ins.right += 8;
      if (ins.left + ins.right > w * 0.8 || ins.top + ins.bottom > h * 0.8) {
        Object.assign(ins, base);
        break;
      }
    }
    this.iso.setViewport(w, h, ins);
    this.insets = ins;
  }

  /** Separating-axis test between a world rectangle (as a block of height 1) and a screen box. */
  private shapeHits(s: { x0: number; z0: number; x1: number; z1: number }, b: { x0: number; y0: number; x1: number; y1: number }): boolean {
    const pts: Array<[number, number]> = [];
    for (const y of [0, 1.1]) {
      pts.push(this.iso.worldToScreen(s.x0, y, s.z0), this.iso.worldToScreen(s.x1, y, s.z0), this.iso.worldToScreen(s.x1, y, s.z1), this.iso.worldToScreen(s.x0, y, s.z1));
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (maxX < b.x0 || minX > b.x1 || maxY < b.y0 || minY > b.y1) return false;
    // Ground-plane edges of the parallelogram are the remaining separating axes (both heights share them).
    const corners: Array<[number, number]> = [
      [b.x0, b.y0],
      [b.x1, b.y0],
      [b.x1, b.y1],
      [b.x0, b.y1],
    ];
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % 4];
      const nx = -(c[1] - a[1]);
      const ny = c[0] - a[0];
      let pMin = Infinity;
      let pMax = -Infinity;
      for (const [x, y] of pts) {
        const d = x * nx + y * ny;
        pMin = Math.min(pMin, d);
        pMax = Math.max(pMax, d);
      }
      let qMin = Infinity;
      let qMax = -Infinity;
      for (const [x, y] of corners) {
        const d = x * nx + y * ny;
        qMin = Math.min(qMin, d);
        qMax = Math.max(qMax, d);
      }
      if (pMax < qMin || qMax < pMin) return false;
    }
    return true;
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
    if (on) {
      this.dotN = 0;
      this.sigN = 0;
    }
  }

  setEcoMode(on: boolean): void {
    this.ecoMode = on;
  }

  isEcoMode(): boolean {
    return this.ecoMode;
  }

  setRenderPaused(paused: boolean): void {
    this.renderPaused = paused;
    this.lastFrameMs = 0;
  }

  isRenderPaused(): boolean {
    return this.renderPaused;
  }

  startRenderLoop(onTick: (dt: number) => void): void {
    this.engine.runRenderLoop(() => {
      if (document.hidden || this.renderPaused || this.exporting) return;
      const now = performance.now();
      if (this.ecoMode && this.lastFrameMs > 0 && now - this.lastFrameMs < 32) return;
      const dt = this.lastFrameMs > 0 ? Math.min(0.1, (now - this.lastFrameMs) / 1000) : 1 / 30;
      this.lastFrameMs = now;
      onTick(dt);
      this.clipLabels();
      this.scene.render();
    });
  }

  /** Hide any label not wholly inside the free area (canvas minus overlays), so no name is cut mid-word. */
  private clipLabels(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const ins = this.insets;
    const top = ins.top - 8;
    const bottom = h - ins.bottom + 8;
    for (const t of this.clipTargets) {
      const [x0, y0] = this.iso.contentToPx(t.box.x0, t.box.y1);
      const [x1, y1] = this.iso.contentToPx(t.box.x1, t.box.y0);
      t.mesh.isVisible = x0 >= -1 && y0 >= top && x1 <= w + 1 && y1 <= bottom;
    }
  }

  /**
   * Downloads a w×h PNG of the clean embed: the stage is laid out and fitted for a clean w×h
   * landscape frame, drawn on the live canvas at 2× and downsampled, then the view is restored.
   * Everything runs in one task, so the page never shows the export frame.
   */
  async exportPng(filename: string, width = 1600, height = 900): Promise<void> {
    const scale = 2;
    const saved = { fit: this.fitReq, orientation, selected: this.selected, solo: this.solo };
    this.exporting = true;
    let data = '';
    try {
      setOrientation('landscape');
      this.view = { w: width, h: height, scale };
      this.engine.setSize(width * scale, height * scale);
      this.rebuildWith({ base: { top: 12, right: 12, bottom: 12, left: 12 }, obstacles: [], clean: true }, saved.selected, saved.solo);
      if (!this.scene.isReady()) await this.scene.whenReadyAsync();
      this.scene.render();
      const out = document.createElement('canvas');
      out.width = width;
      out.height = height;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('2D canvas unavailable for PNG export');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.canvas, 0, 0, width, height);
      data = out.toDataURL('image/png');
    } finally {
      this.view = null;
      setOrientation(saved.orientation);
      this.engine.resize();
      if (saved.fit) this.rebuildWith(saved.fit, saved.selected, saved.solo);
      this.scene.render();
      this.exporting = false;
      this.lastFrameMs = 0;
    }
    const a = document.createElement('a');
    a.href = data;
    a.download = filename;
    a.click();
  }

  /** Rebuild the current stage for `fit`, keeping selection, solo and the latest state. */
  private rebuildWith(fit: FitRequest, selected: string | null, solo: string | null): void {
    this.build(this.topo, this.flowPaths, this.palette, fit);
    this.setSelected(selected);
    if (solo) this.setSolo(solo);
    if (this.lastState) this.update(0, this.lastState);
  }

  private handleResize = (): void => {
    this.engine.setHardwareScalingLevel(1 / Math.min(2, window.devicePixelRatio || 1));
    this.engine.resize();
    this.iso.setViewport(this.canvas.clientWidth, this.canvas.clientHeight, this.insets);
  };

  resize(): void {
    this.handleResize();
  }
}
