import type { DataMode, EngineState, NodeState } from '../engine/types';
import { replicaRange, STAGES, type StageNumber, type StageTopology, TOPOLOGY, type TopoNode } from '../model/topology';
import { type IconName, iconFor, iconUrl } from '../theme/icons';
import type { ThemeName } from '../theme/palette';

export interface OverlayActions {
  onStage: (stage: StageNumber) => void;
  onMode: (mode: DataMode) => void;
  onUsers: (n: number) => void;
  onBurst: () => void;
  onDrain: () => void;
  onAutoWaves: (on: boolean) => void;
  onPause: (paused: boolean) => void;
  onExport: () => void;
  onEmbed: () => void;
  onTheme: (theme: ThemeName) => void;
  onSelect: (id: string) => void;
  onLayoutChange: () => void;
}

const STATUS_WORD: Record<NodeState['status'], string> = {
  idle: 'Idle',
  ok: 'Serving',
  saturated: 'Saturated',
  failing: 'Failing',
};

/** Text with a line-break opportunity after each `sep` and nowhere else. */
function breakable(text: string, sep: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const parts = text.split(sep);
  parts.forEach((part, i) => {
    frag.append(i < parts.length - 1 ? `${part}${sep}` : part);
    if (i < parts.length - 1) frag.append(document.createElement('wbr'));
  });
  return frag;
}

/** A component's brand mark; decorative, since its name always sits beside it. */
function iconEl(node: TopoNode, theme: ThemeName): HTMLImageElement {
  const img = el('img', 'icon');
  const name = iconFor(node);
  img.dataset.icon = name;
  img.src = iconUrl(name, theme);
  img.alt = '';
  img.decoding = 'async';
  return img;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function legendSvg(kind: string): string {
  const svg = (body: string, w = 28) => `<svg width="${w}" height="12" viewBox="0 0 ${w} 12" aria-hidden="true">${body}</svg>`;
  switch (kind) {
    case 'data':
      return svg('<line x1="1" y1="6" x2="21" y2="6" stroke="var(--edge-data)" stroke-width="2"/><path d="M20 2 L27 6 L20 10 Z" fill="var(--edge-data)"/>');
    case 'control':
      return svg('<line x1="1" y1="6" x2="21" y2="6" stroke="var(--edge-control)" stroke-width="2" stroke-dasharray="4 3"/><path d="M20 2 L27 6 L20 10 Z" fill="var(--edge-control)"/>');
    case 'request':
      return svg('<circle cx="6" cy="6" r="4.5" fill="var(--dot-request)"/>', 12);
    case 'response':
      return svg('<circle cx="6" cy="6" r="4.5" fill="var(--dot-response)"/>', 12);
    case 'signal':
      return svg('<circle cx="6" cy="6" r="3.8" fill="none" stroke="var(--dot-signal)" stroke-width="2"/>', 12);
    case 'running':
      return svg('<rect x="1" y="1" width="10" height="10" fill="var(--role-compute)"/>', 12);
    case 'pending':
      return svg('<rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="var(--pod-pending)" stroke-width="1.6"/>', 12);
    case 'terminating':
      return svg('<rect x="1" y="1" width="10" height="10" fill="var(--role-compute)" opacity="0.5"/>', 12);
    case 'saturated':
      return svg('<rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="var(--status-saturated)" stroke-width="2"/>', 12);
    case 'failing':
      return svg('<rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="var(--status-failing)" stroke-width="2"/>', 12);
    default:
      return svg(`<rect x="1" y="3" width="10" height="6" fill="var(--role-${kind.slice('role:'.length)})"/>`, 12);
  }
}

export class Overlay {
  private stage: StageNumber = 1;
  private mode: DataMode = 'simulation';
  private selected: string | null = null;
  private clean = false;
  private toastTimer = 0;
  private lastInspectorKey = '';
  private theme: ThemeName = 'light';

  private readonly tabs = new Map<StageNumber, HTMLButtonElement>();
  private readonly compButtons = new Map<string, HTMLButtonElement>();
  private readonly q: <T extends HTMLElement>(sel: string) => T;

  constructor(
    private readonly root: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly actions: OverlayActions,
  ) {
    this.q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
    this.render();
    this.bind();
  }

  private render(): void {
    const tabs = STAGES.map(
      (n) =>
        `<button type="button" role="tab" id="tab-${n}" aria-controls="stage-panel" aria-selected="false" tabindex="-1" data-stage="${n}">${TOPOLOGY[n].tab}</button>`,
    ).join('');
    const legend: Array<[string, string]> = [
      ['data', 'Request path'],
      ['control', 'Metric or scale signal'],
      ['request', 'Request'],
      ['response', 'Response'],
      ['signal', 'Scaler poll'],
      ['role:ingress', 'Ingress'],
      ['role:compute', 'Compute'],
      ['role:data', 'Data store'],
      ['role:model', 'Model'],
      ['role:control', 'Control plane'],
      ['running', 'Pod running'],
      ['pending', 'Pod starting'],
      ['terminating', 'Pod stopping'],
      ['saturated', 'Saturated'],
      ['failing', 'Failing'],
    ];
    const legendItems = legend.map(([k, label]) => `<li>${legendSvg(k)}<span>${label}</span></li>`).join('');

    this.root.innerHTML = `
      <header class="topbar">
        <span class="brand">Chatbot Scale Lab</span>
        <div class="tabs" role="tablist" aria-label="Lab stage">${tabs}</div>
        <div class="actions">
          <div class="segmented" role="group" aria-label="Data source">
            <button type="button" data-mode="simulation" aria-pressed="true">Simulation</button>
            <button type="button" data-mode="live" aria-pressed="false">Live</button>
          </div>
          <button type="button" class="btn" data-action="pause" aria-pressed="false">Pause</button>
          <button type="button" class="btn" data-action="export">Export PNG</button>
          <button type="button" class="btn" data-action="embed">Embed URL</button>
          <button type="button" class="btn" data-action="theme" aria-pressed="false">Dark theme</button>
        </div>
      </header>

      <aside class="rail" id="rail" aria-label="Controls and details">
      <section class="stage-head panel" id="stage-panel" role="tabpanel" aria-labelledby="tab-1">
        <h1 id="stageTitle"></h1>
        <p id="stageSummary"></p>
        <code class="path" id="stageManifest"></code>
      </section>

        <div class="sheet-toggles" role="group" aria-label="Panels">
          <button type="button" class="btn" data-sheet="panelLoad" aria-expanded="false" aria-controls="panelLoad">Load</button>
          <button type="button" class="btn" data-sheet="panelInspect" aria-expanded="false" aria-controls="panelInspect">Details</button>
          <button type="button" class="btn" data-sheet="panelComponents" aria-expanded="false" aria-controls="panelComponents">Components</button>
          <button type="button" class="btn" data-sheet="panelLegend" aria-expanded="false" aria-controls="panelLegend">Legend</button>
        </div>
        <section class="panel sheet" id="panelLoad" aria-labelledby="loadTitle">
          <h2 id="loadTitle">Load</h2>
          <div class="field">
            <label for="users">Users</label>
            <output id="usersOut" for="users">40</output>
          </div>
          <input type="range" id="users" min="0" max="200" step="1" value="40" />
          <div class="row">
            <button type="button" class="btn" id="btnBurst">Burst +100</button>
            <button type="button" class="btn" id="btnDrain">Drain</button>
            <button type="button" class="btn" id="btnWaves" aria-pressed="true">Auto waves</button>
          </div>
          <p class="hint" id="loadHint">Auto waves ramp between 10 and 90 users every two minutes.</p>
          <div class="row sheet-actions" role="group" aria-label="View actions">
            <button type="button" class="btn" data-action="pause" aria-pressed="false">Pause</button>
            <button type="button" class="btn" data-action="export">Export PNG</button>
            <button type="button" class="btn" data-action="embed">Embed URL</button>
            <button type="button" class="btn" data-action="theme" aria-pressed="false">Dark theme</button>
          </div>
        </section>
        <section class="panel sheet inspector" id="panelInspect" aria-labelledby="inspTitle">
          <h2 id="inspTitle"></h2>
          <p class="kind" id="inspKind"></p>
          <dl class="spec" id="inspSpec"></dl>
          <h3 id="inspStateTitle"></h3>
          <dl class="spec state" id="inspState"></dl>
          <ul class="facts" id="inspFacts"></ul>
        </section>
        <nav class="panel sheet components" id="panelComponents" aria-labelledby="compTitle">
          <h2 id="compTitle">Components</h2>
          <ul id="compList"></ul>
        </nav>
        <section class="panel sheet legend-sheet" id="panelLegend" aria-labelledby="legendTitleSheet">
          <h2 id="legendTitleSheet">Legend</h2>
          <ul class="legend">${legendItems}</ul>
        </section>
      </aside>

      <footer class="foot panel">
        <p class="simline"><span class="tag" id="modeTag">Simulation</span><span id="modeLine">Modelled from the stage manifests, not measured</span></p>
        <ul class="legend" aria-label="Legend">${legendItems}</ul>
      </footer>

      <div class="clean-title" id="cleanTitle">
        <span id="cleanStage"></span>
        <span class="tag" id="cleanTag">Simulation</span>
      </div>

      <p class="sr-only" id="srDesc"></p>
      <p class="sr-only" aria-live="polite" id="srSelect"></p>
      <div class="toast" role="status" aria-live="polite" id="toast"></div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[role="tab"]').forEach((b) => this.tabs.set(Number(b.dataset.stage) as StageNumber, b));
  }

  private bind(): void {
    for (const [stage, btn] of this.tabs) {
      btn.addEventListener('click', () => this.actions.onStage(stage));
      btn.addEventListener('keydown', (e) => {
        const order = [...this.tabs.keys()];
        const i = order.indexOf(stage);
        let next: StageNumber | null = null;
        if (e.key === 'ArrowRight') next = order[(i + 1) % order.length];
        else if (e.key === 'ArrowLeft') next = order[(i - 1 + order.length) % order.length];
        else if (e.key === 'Home') next = order[0];
        else if (e.key === 'End') next = order[order.length - 1];
        if (next === null) return;
        e.preventDefault();
        this.actions.onStage(next);
        this.tabs.get(next)?.focus();
      });
    }

    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => this.actions.onMode(b.dataset.mode as DataMode)),
    );

    const byAction = (a: string) => this.root.querySelectorAll<HTMLButtonElement>(`[data-action="${a}"]`);
    byAction('pause').forEach((b) =>
      b.addEventListener('click', () => {
        const next = !this.isPausedByUser();
        this.setPaused(next);
        this.actions.onPause(next);
      }),
    );
    byAction('export').forEach((b) => b.addEventListener('click', () => this.actions.onExport()));
    byAction('embed').forEach((b) => b.addEventListener('click', () => this.actions.onEmbed()));
    byAction('theme').forEach((b) =>
      b.addEventListener('click', () => this.actions.onTheme(b.getAttribute('aria-pressed') === 'true' ? 'light' : 'dark')),
    );

    const slider = this.q<HTMLInputElement>('#users');
    slider.addEventListener('input', () => {
      this.q('#usersOut').textContent = slider.value;
      this.setAutoWaves(false);
      this.actions.onUsers(Number(slider.value));
    });
    this.q('#btnBurst').addEventListener('click', () => this.actions.onBurst());
    this.q('#btnDrain').addEventListener('click', () => {
      slider.value = '0';
      this.q('#usersOut').textContent = '0';
      this.setAutoWaves(false);
      this.actions.onDrain();
    });
    const waves = this.q<HTMLButtonElement>('#btnWaves');
    waves.addEventListener('click', () => {
      const next = waves.getAttribute('aria-pressed') !== 'true';
      this.setAutoWaves(next);
      this.actions.onAutoWaves(next);
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-sheet]').forEach((b) =>
      b.addEventListener('click', () => {
        const open = b.getAttribute('aria-expanded') !== 'true';
        this.openSheet(open ? b.dataset.sheet! : null);
      }),
    );
  }

  private openSheet(id: string | null): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-sheet]').forEach((b) => b.setAttribute('aria-expanded', String(b.dataset.sheet === id)));
    this.root.querySelectorAll<HTMLElement>('.sheet').forEach((s) => s.classList.toggle('open', s.id === id));
    this.root.classList.toggle('sheet-open', id !== null);
  }

  // -------------------------------------------------------------------------------------
  // State sync
  // -------------------------------------------------------------------------------------

  setStage(stage: StageNumber): void {
    this.stage = stage;
    const topo = TOPOLOGY[stage];
    for (const [n, b] of this.tabs) {
      const on = n === stage;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    this.q('#stage-panel').setAttribute('aria-labelledby', `tab-${stage}`);
    this.q('#stageTitle').textContent = topo.title;
    this.q('#stageSummary').textContent = topo.summary;
    this.q('#stageManifest').replaceChildren(breakable(topo.manifest, '/'));
    this.q('#cleanStage').textContent = topo.title;

    const list = this.q('#compList');
    list.replaceChildren();
    this.compButtons.clear();
    for (const node of topo.nodes) {
      const li = el('li');
      const b = el('button', 'comp');
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.append(iconEl(node, this.theme), el('span', 'comp-name', node.label), el('span', 'comp-kind', node.used ? node.k8sKind : node.unusedNote ?? 'Not used'));
      b.dataset.role = node.role;
      if (!node.used) b.classList.add('unused');
      b.addEventListener('click', () => this.actions.onSelect(node.id));
      li.append(b);
      list.append(li);
      this.compButtons.set(node.id, b);
    }
    this.describe(topo);
    this.lastInspectorKey = '';
  }

  private describe(topo: StageTopology): void {
    const name = (id: string) => topo.nodes.find((n) => n.id === id)?.label ?? id;
    const parts = topo.nodes.map((n) => `${n.label} (${n.used ? n.detail : n.unusedNote ?? 'not used'})`);
    const data = topo.edges.filter((e) => e.kind === 'data').map((e) => `${name(e.from)} to ${name(e.to)} over ${e.label}`);
    const control = topo.edges.filter((e) => e.kind !== 'data').map((e) => `${name(e.from)} to ${name(e.to)}: ${e.label}`);
    const text = `${topo.title}. ${topo.summary} Components: ${parts.join('; ')}. Request path: ${data.join('; ')}. Control path: ${control.join('; ')}.`;
    this.q('#srDesc').textContent = text;
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', `Isometric system diagram of ${topo.title}`);
    this.canvas.setAttribute('aria-describedby', 'srDesc');
  }

  setMode(mode: DataMode): void {
    this.mode = mode;
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    const live = mode === 'live';
    for (const id of ['#users', '#btnBurst', '#btnDrain', '#btnWaves']) this.q<HTMLButtonElement>(id).disabled = live;
    this.q('#loadHint').textContent = live
      ? 'Load controls drive the simulation only. In Live mode, run cmd/loadgen against the cluster.'
      : 'Auto waves ramp between 10 and 90 users every two minutes.';
    this.lastInspectorKey = '';
  }

  setTheme(theme: ThemeName): void {
    this.theme = theme;
    this.root.querySelectorAll('[data-action="theme"]').forEach((b) => b.setAttribute('aria-pressed', String(theme === 'dark')));
    this.root.querySelectorAll<HTMLImageElement>('img[data-icon]').forEach((img) => {
      img.src = iconUrl(img.dataset.icon as IconName, theme);
    });
  }

  setPaused(paused: boolean): void {
    this.root.querySelectorAll('[data-action="pause"]').forEach((b) => {
      b.setAttribute('aria-pressed', String(paused));
      b.textContent = paused ? 'Resume' : 'Pause';
    });
  }

  isPausedByUser(): boolean {
    return this.q('[data-action="pause"]').getAttribute('aria-pressed') === 'true';
  }

  setAutoWaves(on: boolean): void {
    this.q('#btnWaves').setAttribute('aria-pressed', String(on));
  }

  setUsers(n: number): void {
    this.q<HTMLInputElement>('#users').value = String(n);
    this.q('#usersOut').textContent = String(n);
  }

  setClean(clean: boolean): void {
    this.clean = clean;
    document.documentElement.classList.toggle('clean', clean);
    this.actions.onLayoutChange();
  }

  isClean(): boolean {
    return this.clean;
  }

  select(id: string | null): void {
    this.selected = id;
    for (const [nid, b] of this.compButtons) b.setAttribute('aria-pressed', String(nid === id));
    const node = id ? TOPOLOGY[this.stage].nodes.find((n) => n.id === id) : undefined;
    if (node) this.q('#srSelect').textContent = `Selected ${node.label}`;
    this.lastInspectorKey = '';
  }

  update(state: EngineState): void {
    const tag = this.mode === 'live' ? 'Live' : 'Simulation';
    const line =
      this.mode === 'live'
        ? state.liveConnected
          ? `Measured by telemetry-bridge · ${state.liveEndpoint}`
          : `Waiting for telemetry-bridge at ${state.liveEndpoint}`
        : 'Modelled from the stage manifests, not measured';
    if (this.q('#modeTag').textContent !== tag) {
      this.q('#modeTag').textContent = tag;
      this.q('#cleanTag').textContent = tag;
    }
    if (this.q('#modeLine').textContent !== line) this.q('#modeLine').textContent = line;
    if (state.autoWaves && this.mode === 'simulation') {
      const out = this.q('#usersOut');
      const v = String(state.usersTarget);
      if (out.textContent !== v) {
        out.textContent = v;
        this.q<HTMLInputElement>('#users').value = v;
      }
    }
    this.renderInspector(state);
  }

  private renderInspector(state: EngineState): void {
    const topo = TOPOLOGY[this.stage];
    const node = topo.nodes.find((n) => n.id === (this.selected ?? topo.defaultFocus))!;
    const ns = state.nodes.get(node.id);
    const stateRows = this.stateRows(node, ns);
    const key = `${node.id}|${this.mode}|${JSON.stringify(stateRows)}`;
    if (key === this.lastInspectorKey) return;
    const sameNode = this.lastInspectorKey.startsWith(`${node.id}|${this.mode}|`);
    this.lastInspectorKey = key;

    if (!sameNode) {
      this.q('#inspTitle').replaceChildren(iconEl(node, this.theme), document.createTextNode(node.label));
      const kind = this.q('#inspKind');
      kind.replaceChildren(document.createTextNode(`${node.k8sKind} · `), el('code', undefined, node.objectName));
      const spec = this.q('#inspSpec');
      spec.replaceChildren();
      const add = (dl: HTMLElement, k: string, v: string | HTMLElement) => {
        const dd = el('dd');
        if (typeof v === 'string') dd.textContent = v;
        else dd.append(v);
        dl.append(el('dt', undefined, k), dd);
      };
      const range = replicaRange(node);
      if (range) add(spec, 'Replicas', range);
      add(spec, 'Scaling trigger', node.trigger);
      if (node.slotsPerPod) {
        const v = el('span');
        v.append(`${node.slotsPerPod} per pod `, el('code', undefined, node.slotsSource ?? ''));
        add(spec, 'Slots', v);
      }
      if (node.env?.length) {
        const v = el('span', 'env');
        for (const [k, val] of node.env) {
          const c = el('code');
          c.append(breakable(`${k}=${val}`, '='));
          v.append(c);
        }
        add(spec, 'Config', v);
      }
      const manifest = el('code', 'path');
      manifest.append(breakable(node.manifestRef, '/'));
      add(spec, 'Manifest', manifest);
      const facts = this.q('#inspFacts');
      facts.replaceChildren(...(node.facts ?? []).map((f) => el('li', undefined, f)));
    }

    this.q('#inspStateTitle').textContent = !node.used
      ? 'Not used in this stage'
      : this.mode === 'live'
        ? state.liveConnected
          ? 'Measured state'
          : 'Measured state (not connected)'
        : 'Modelled state';
    const dl = this.q('#inspState');
    dl.replaceChildren();
    for (const [k, v] of stateRows) {
      const dd = el('dd', undefined, v);
      if (k === 'Status') dd.dataset.status = ns?.status ?? 'idle';
      dl.append(el('dt', undefined, k), dd);
    }
  }

  private stateRows(node: TopoNode, ns: NodeState | undefined): Array<[string, string]> {
    if (!node.used) return [['Why dimmed', node.unusedNote ?? 'Not used in this stage']];
    if (!ns) return [];
    const rows: Array<[string, string]> = [['Status', STATUS_WORD[ns.status]]];
    if (node.replicas) rows.push(['Pods ready / desired', `${ns.ready} / ${ns.desired}`]);
    if (node.slotsPerPod) rows.push(['Slots busy', `${ns.busy} / ${ns.capacity}`]);
    if (ns.waitingLabel) rows.push(['Waiting', `${ns.waiting} (${ns.waitingLabel})`]);
    if (ns.note && !node.replicas) rows.push(['Now', ns.note]);
    for (const f of ns.facts) rows.push(f);
    return rows;
  }

  toast(msg: string): void {
    const t = this.q('#toast');
    t.textContent = msg;
    t.classList.add('visible');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('visible'), 2600);
  }

  /** Screen areas the diagram must stay clear of (CSS px, relative to the canvas). */
  obstacles(): DOMRect[] {
    const sel = this.clean ? ['#cleanTitle'] : ['.topbar', '.stage-head', '.rail', '.foot'];
    const out: DOMRect[] = [];
    for (const s of sel) {
      const e = this.root.querySelector<HTMLElement>(s);
      if (!e) continue;
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && getComputedStyle(e).display !== 'none') out.push(r);
    }
    return out;
  }
}
