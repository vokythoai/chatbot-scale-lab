import type { ChatbotClusterScene } from '../artifacts/ChatbotClusterScene';
import type { ChatbotScaleEngine } from '../engine/ChatbotScaleEngine';
import {
  STAGE_DEFINITIONS,
  type ChatbotSimSnapshot,
  type ComponentId,
  type StageNumber,
  type ZoomTier,
} from '../engine/types';

const COMPONENT_DOCK: Array<{ id: ComponentId; label: string }> = [
  { id: 'users-edge', label: '01 Users / Shield' },
  { id: 'gateway-queue', label: '02 Gateway / Queue' },
  { id: 'autoscaler-brain', label: '03 Autoscaler' },
  { id: 'worker-pods', label: '04 Pods / Pause' },
  { id: 'llm-engine', label: '05 vLLM GPU' },
];

export class StudioOverlay {
  private cleanMode = false;
  private selectedComponent: ComponentId | null = null;
  private toastTimer: number | null = null;

  private stageButtons = new Map<StageNumber, HTMLButtonElement>();
  private dockButtons = new Map<ComponentId, HTMLButtonElement>();

  private elModeSim!: HTMLButtonElement;
  private elModeLive!: HTMLButtonElement;
  private elLiveBadge!: HTMLSpanElement;
  private elZoomBadge!: HTMLSpanElement;
  private elStageTitle!: HTMLElement;
  private elBottleneck!: HTMLElement;
  private elSolution!: HTMLElement;
  private elManifestPath!: HTMLElement;

  private elMetricUsers!: HTMLElement;
  private elMetricCpu!: HTMLElement;
  private elMetricTtft!: HTMLElement;
  private elMetricPods!: HTMLElement;
  private elMetricKv!: HTMLElement;
  private elMetricCost!: HTMLElement;
  private elLogList!: HTMLElement;
  private elUserSlider!: HTMLInputElement;
  private elAutoWaveBtn!: HTMLButtonElement;
  private elSoloBtn!: HTMLButtonElement;
  private elToast!: HTMLElement;
  private nodeLabelEls = new Map<
    ComponentId,
    {
      root: HTMLButtonElement;
      dot: HTMLSpanElement;
      title: HTMLSpanElement;
      status: HTMLSpanElement;
      lastX: number;
      lastY: number;
      lastVisible: boolean | null;
      lastAccent: string;
    }
  >();

  constructor(
    private readonly root: HTMLElement,
    private readonly sim: ChatbotScaleEngine,
    private readonly cluster: ChatbotClusterScene,
  ) {
    this.render();
    this.bindEvents();
    this.syncStageUI(this.sim.getStage());
  }

  private render(): void {
    const stagePills = ([1, 2, 3, 4, 5] as StageNumber[])
      .map(
        (n) =>
          `<button class="stage-pill" data-stage="${n}">${STAGE_DEFINITIONS[n].shortTitle}</button>`,
      )
      .join('');

    const dockPills = COMPONENT_DOCK.map(
      (c) => `<button class="dock-btn" data-comp="${c.id}">${c.label}</button>`,
    ).join('');

    this.root.innerHTML = `
      <div class="node-labels-layer" id="nodeLabelsLayer"></div>

      <div class="hud-top-bar">
        <div class="brand-cluster">
          <span class="brand-dot"></span>
          <span class="brand-title">Chatbot Scale Lab</span>
          <span class="brand-sep">/</span>
          <span class="zoom-badge" id="zoomBadge">MACRO</span>
        </div>

        <div class="stage-switcher" id="stageSwitcher">
          ${stagePills}
        </div>

        <div class="mode-actions">
          <div class="dual-mode-group" title="Switch between browser simulation and local kind telemetry-bridge (:8090)">
            <button class="mode-btn active" id="btnModeSim">SIM</button>
            <button class="mode-btn" id="btnModeLive">LIVE K8S</button>
            <span class="live-dot" id="liveDot"></span>
          </div>
          <button class="tool-btn" id="btnEco" title="Toggle 30fps Eco Mode (keeps laptop cool)">Eco 30fps</button>
          <button class="tool-btn" id="btnPause" title="Pause/Resume 3D render loop">Pause</button>
          <button class="tool-btn" id="btnClean" title="Toggle Clean Studio mode (H)">Clean (H)</button>
          <button class="tool-btn" id="btnExport" title="Export 2x studio PNG for article">Export PNG</button>
          <button class="tool-btn" id="btnEmbed" title="Copy embeddable stage URL">Embed URL</button>
        </div>
      </div>

      <aside class="hud-left-card">
        <div class="card-kicker">EVOLUTION STORY</div>
        <h2 class="stage-heading" id="stageTitle"></h2>
        <div class="story-block">
          <span class="story-label bad">Bottleneck</span>
          <p id="stageBottleneck"></p>
        </div>
        <div class="story-block">
          <span class="story-label good">Architecture Fix</span>
          <p id="stageSolution"></p>
        </div>
        <div class="manifest-pill" id="stageManifest"></div>

        <div class="controls-section">
          <div class="controls-row">
            <button class="action-btn primary" id="btnSpike">Burst +190 Users</button>
            <button class="action-btn" id="btnDrain">Drain → 0</button>
          </div>
          <div class="slider-row">
            <label for="userSlider">Manual Users</label>
            <input type="range" id="userSlider" min="0" max="320" value="90" />
            <button class="tiny-pill active" id="btnAutoWaves">Auto Waves</button>
          </div>
        </div>

        <div class="log-panel">
          <div class="card-kicker">SCALING EVENT LOG</div>
          <div class="log-list" id="logList"></div>
        </div>
      </aside>

      <aside class="hud-right-metrics">
        <div class="metric-tile">
          <span class="m-label">CONCURRENT USERS</span>
          <strong class="m-val" id="mUsers">0</strong>
        </div>
        <div class="metric-tile">
          <span class="m-label">POD CPU (HPA TRAP)</span>
          <strong class="m-val" id="mCpu">0%</strong>
        </div>
        <div class="metric-tile">
          <span class="m-label">P99 TTFT LATENCY</span>
          <strong class="m-val" id="mTtft">0 ms</strong>
        </div>
        <div class="metric-tile">
          <span class="m-label">PODS RUN / DESIRED</span>
          <strong class="m-val" id="mPods">0 / 0</strong>
        </div>
        <div class="metric-tile">
          <span class="m-label">vLLM KV CACHE</span>
          <strong class="m-val" id="mKv">0%</strong>
        </div>
        <div class="metric-tile">
          <span class="m-label">EST. COST / 1M TOK</span>
          <strong class="m-val" id="mCost">$0.00</strong>
        </div>
      </aside>

      <div class="hud-bottom-dock">
        <button class="dock-btn active" id="btnOverview">Overview</button>
        ${dockPills}
        <span class="dock-sep"></span>
        <button class="dock-btn" id="btnSolo">Solo</button>
      </div>

      <div class="studio-toast" id="studioToast"></div>
    `;

    this.elModeSim = this.root.querySelector('#btnModeSim')!;
    this.elModeLive = this.root.querySelector('#btnModeLive')!;
    this.elLiveBadge = this.root.querySelector('#liveDot')!;
    this.elZoomBadge = this.root.querySelector('#zoomBadge')!;
    this.elStageTitle = this.root.querySelector('#stageTitle')!;
    this.elBottleneck = this.root.querySelector('#stageBottleneck')!;
    this.elSolution = this.root.querySelector('#stageSolution')!;
    this.elManifestPath = this.root.querySelector('#stageManifest')!;
    this.elMetricUsers = this.root.querySelector('#mUsers')!;
    this.elMetricCpu = this.root.querySelector('#mCpu')!;
    this.elMetricTtft = this.root.querySelector('#mTtft')!;
    this.elMetricPods = this.root.querySelector('#mPods')!;
    this.elMetricKv = this.root.querySelector('#mKv')!;
    this.elMetricCost = this.root.querySelector('#mCost')!;
    this.elLogList = this.root.querySelector('#logList')!;
    this.elUserSlider = this.root.querySelector('#userSlider')!;
    this.elAutoWaveBtn = this.root.querySelector('#btnAutoWaves')!;
    this.elSoloBtn = this.root.querySelector('#btnSolo')!;
    this.elToast = this.root.querySelector('#studioToast')!;

    this.root.querySelectorAll<HTMLButtonElement>('.stage-pill').forEach((btn) => {
      this.stageButtons.set(Number(btn.dataset.stage) as StageNumber, btn);
    });
    this.root.querySelectorAll<HTMLButtonElement>('.dock-btn[data-comp]').forEach((btn) => {
      this.dockButtons.set(btn.dataset.comp as ComponentId, btn);
    });

    // Create crisp native Retina DOM node labels projected from 3D anchors
    const layer = this.root.querySelector<HTMLElement>('#nodeLabelsLayer')!;
    for (const c of COMPONENT_DOCK) {
      const btn = document.createElement('button');
      btn.className = 'node-label';
      btn.type = 'button';

      const head = document.createElement('div');
      head.className = 'nl-head';

      const dot = document.createElement('span');
      dot.className = 'nl-dot';

      const idx = document.createElement('span');
      idx.className = 'nl-idx';
      idx.textContent = c.label.slice(0, 2);

      const title = document.createElement('span');
      title.className = 'nl-title';
      title.textContent = c.label.slice(3);

      head.append(dot, idx, title);

      const status = document.createElement('div');
      status.className = 'nl-status';

      btn.append(head, status);
      btn.addEventListener('click', () => {
        this.selectedComponent = c.id;
        if (this.cluster.getSoloComponent()) {
          this.cluster.setSoloComponent(c.id);
        } else {
          this.cluster.cameraRig.focusComponent(c.id, 'micro');
        }
        this.syncDockUI();
      });
      layer.appendChild(btn);
      this.nodeLabelEls.set(c.id, {
        root: btn,
        dot,
        title,
        status,
        lastX: Number.NaN,
        lastY: Number.NaN,
        lastVisible: null,
        lastAccent: '',
      });
    }
  }

  private bindEvents(): void {
    this.stageButtons.forEach((btn, stage) => {
      btn.addEventListener('click', () => {
        this.sim.setStage(stage);
        this.syncStageUI(stage);
      });
    });

    this.elModeSim.addEventListener('click', () => {
      this.sim.setMode('simulation');
      this.elModeSim.classList.add('active');
      this.elModeLive.classList.remove('active');
      this.showToast('Interactive browser Simulation active');
    });

    this.elModeLive.addEventListener('click', () => {
      this.sim.setMode('live');
      this.elModeLive.classList.add('active');
      this.elModeSim.classList.remove('active');
      this.showToast('Connecting to telemetry-bridge at http://localhost:8090/api/telemetry ...');
    });

    this.root.querySelector('#btnSpike')!.addEventListener('click', () => {
      this.sim.triggerTrafficSpike();
    });

    this.root.querySelector('#btnDrain')!.addEventListener('click', () => {
      this.sim.drainTraffic();
      this.elAutoWaveBtn.classList.remove('active');
      this.elUserSlider.value = '0';
    });

    this.elAutoWaveBtn.addEventListener('click', () => {
      const next = !this.elAutoWaveBtn.classList.contains('active');
      this.elAutoWaveBtn.classList.toggle('active', next);
      this.sim.setAutoWaves(next);
    });

    this.elUserSlider.addEventListener('input', () => {
      this.elAutoWaveBtn.classList.remove('active');
      this.sim.setAutoWaves(false);
      this.sim.setManualUsers(Number(this.elUserSlider.value));
    });

    this.root.querySelector('#btnOverview')!.addEventListener('click', () => {
      this.selectedComponent = null;
      this.cluster.setSoloComponent(null);
      this.syncDockUI();
    });

    this.dockButtons.forEach((btn, id) => {
      btn.addEventListener('click', () => {
        this.selectedComponent = id;
        if (this.cluster.getSoloComponent()) {
          this.cluster.setSoloComponent(id);
        } else {
          this.cluster.cameraRig.focusComponent(id, 'micro');
        }
        this.syncDockUI();
      });
    });

    this.elSoloBtn.addEventListener('click', () => {
      if (this.cluster.getSoloComponent()) {
        this.cluster.setSoloComponent(null);
      } else {
        const target = this.selectedComponent ?? 'autoscaler-brain';
        this.selectedComponent = target;
        this.cluster.setSoloComponent(target);
      }
      this.syncDockUI();
    });

    const ecoBtn = this.root.querySelector<HTMLButtonElement>('#btnEco')!;
    ecoBtn.classList.add('eco-active');
    ecoBtn.addEventListener('click', () => {
      const next = !this.cluster.isEcoMode();
      this.cluster.setEcoMode(next);
      this.syncEcoUI(next);
      this.showToast(next ? 'Eco Mode (30fps) — low fan/GPU usage' : 'High-Res 60fps Mode');
    });

    const pauseBtn = this.root.querySelector<HTMLButtonElement>('#btnPause')!;
    pauseBtn.addEventListener('click', () => {
      const next = !this.cluster.isRenderPaused();
      this.cluster.setRenderPaused(next);
      pauseBtn.textContent = next ? 'Resume' : 'Pause';
      this.showToast(next ? '3D rendering paused (0% GPU)' : '3D rendering resumed');
    });

    this.root.querySelector('#btnClean')!.addEventListener('click', () => {
      this.setCleanMode(!this.cleanMode);
    });

    this.root.querySelector('#btnExport')!.addEventListener('click', () => {
      const stage = this.sim.getStage();
      this.cluster.exportStudioPng(`chatbot-scale-stage-0${stage}.png`);
      this.showToast(`Exported 2x PNG for Stage 0${stage}`);
    });

    this.root.querySelector('#btnEmbed')!.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('stage', String(this.sim.getStage()));
      url.searchParams.set('clean', '1');
      if (this.selectedComponent) url.searchParams.set('focus', this.selectedComponent);
      else url.searchParams.delete('focus');
      navigator.clipboard?.writeText(url.toString()).catch(() => {});
      this.showToast(`Copied embed URL: ?stage=${this.sim.getStage()}&clean=1`);
    });

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'h' || e.key === 'H') this.setCleanMode(!this.cleanMode);
      if (e.key >= '1' && e.key <= '5') {
        const st = Number(e.key) as StageNumber;
        this.sim.setStage(st);
        this.syncStageUI(st);
      }
    });
  }

  public setCleanMode(clean: boolean): void {
    this.cleanMode = clean;
    this.root.classList.toggle('clean-mode', clean);
    if (clean) {
      this.showToast('Clean Studio Mode — press H to restore HUD');
    }
  }

  public onExternalComponentPicked(id: ComponentId): void {
    this.selectedComponent = id;
    this.syncDockUI();
  }

  public onZoomTierChanged(tier: ZoomTier): void {
    this.elZoomBadge.textContent = tier;
  }

  public syncModeUI(mode: 'simulation' | 'live'): void {
    this.elModeSim.classList.toggle('active', mode === 'simulation');
    this.elModeLive.classList.toggle('active', mode === 'live');
  }

  public syncEcoUI(eco: boolean): void {
    const ecoBtn = this.root.querySelector<HTMLButtonElement>('#btnEco');
    if (!ecoBtn) return;
    ecoBtn.textContent = eco ? 'Eco 30fps' : '60fps HiDPI';
    ecoBtn.classList.toggle('eco-active', eco);
  }

  public syncStageUI(stage: StageNumber): void {
    const def = STAGE_DEFINITIONS[stage];
    this.stageButtons.forEach((btn, st) => btn.classList.toggle('active', st === stage));
    this.elStageTitle.textContent = def.title;
    this.elBottleneck.textContent = def.bottleneck;
    this.elSolution.textContent = def.solution;
    this.elManifestPath.textContent = `Manifest: ${def.manifestPath}`;
  }

  private syncDockUI(): void {
    const overviewBtn = this.root.querySelector('#btnOverview')!;
    overviewBtn.classList.toggle('active', this.selectedComponent === null);
    this.dockButtons.forEach((btn, id) => btn.classList.toggle('active', id === this.selectedComponent));
    this.elSoloBtn.classList.toggle('active', this.cluster.getSoloComponent() !== null);
  }

  public updateFromSnapshot(snap: ChatbotSimSnapshot): void {
    // Sync crisp native-Retina projected HTML labels only when coordinates/text actually change
    for (const lbl of this.cluster.getProjectedLabels()) {
      const el = this.nodeLabelEls.get(lbl.id);
      if (!el) continue;
      if (!lbl.inView) {
        if (el.lastVisible !== false) {
          el.lastVisible = false;
          el.root.style.opacity = '0';
          el.root.style.pointerEvents = 'none';
        }
        continue;
      }
      if (el.lastVisible !== true) {
        el.lastVisible = true;
        el.root.style.opacity = '1';
        el.root.style.pointerEvents = 'auto';
      }
      const rx = Math.round(lbl.screenX);
      const ry = Math.round(lbl.screenY);
      if (el.lastX !== rx || el.lastY !== ry) {
        el.lastX = rx;
        el.lastY = ry;
        el.root.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -100%)`;
      }
      if (el.lastAccent !== lbl.accent) {
        el.lastAccent = lbl.accent;
        el.dot.style.background = lbl.accent;
      }
      if (el.title.textContent !== lbl.title) el.title.textContent = lbl.title;
      if (el.status.textContent !== lbl.status) el.status.textContent = lbl.status;
    }

    this.elMetricUsers.textContent = String(snap.concurrentUsers);
    this.elMetricCpu.textContent = `${snap.cpuUtilPerc.toFixed(0)}%`;
    this.elMetricCpu.className = `m-val ${snap.stage === 1 && snap.timeoutRatePerc > 15 ? 'warn' : ''}`;

    this.elMetricTtft.textContent = `${Math.round(snap.p99TtftMs)} ms`;
    this.elMetricTtft.className = `m-val ${snap.p99TtftMs > 1800 ? 'danger' : snap.p99TtftMs > 900 ? 'warn' : 'ok'}`;

    this.elMetricPods.textContent = `${snap.runningPods} / ${snap.desiredPods}`;
    this.elMetricKv.textContent = `${Math.round(snap.vllmKvCachePerc * 100)}%`;
    this.elMetricCost.textContent = `$${snap.costPer1MTokensUsd.toFixed(2)}`;
    this.elMetricCost.className = `m-val ${snap.stage >= 4 ? 'ok' : ''}`;

    this.elLiveBadge.className = `live-dot ${snap.mode === 'live' ? (snap.liveConnected ? 'connected' : 'connecting') : ''}`;

    // Build log items with textContent (zero innerHTML XSS risk)
    this.elLogList.replaceChildren(
      ...snap.logs.slice(0, 5).map((l) => {
        const row = document.createElement('div');
        row.className = 'log-item';
        const badge = document.createElement('span');
        badge.className = `log-tag tag-${l.actor.toLowerCase()}`;
        badge.textContent = l.actor;
        const txt = document.createElement('span');
        txt.textContent = l.message;
        row.append(badge, txt);
        return row;
      }),
    );
  }

  public showToast(msg: string): void {
    this.elToast.textContent = msg;
    this.elToast.classList.add('visible');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.elToast.classList.remove('visible');
    }, 2600);
  }
}
