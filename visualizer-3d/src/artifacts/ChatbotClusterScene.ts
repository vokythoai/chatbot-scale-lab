import { Engine, Matrix, PointerEventTypes, Scene, Tools, Vector3 } from '@babylonjs/core';
import type { ChatbotScaleEngine } from '../engine/ChatbotScaleEngine';
import type { ChatbotSimSnapshot, ComponentId, ZoomTier } from '../engine/types';
import { CameraRig } from '../studio/CameraRig';
import { ConduitNetwork } from '../studio/FlowConduit';
import { STUDIO_COLORS, StudioMaterialFactory } from '../studio/palette';
import { createStudioEnvironment } from '../studio/StudioEnvironment';
import { AutoscalerBrainArtifact } from './AutoscalerBrainArtifact';
import type { ArtifactLabelInfo, BaseArtifact } from './BaseArtifact';

export interface ProjectedNodeLabel extends ArtifactLabelInfo {
  screenX: number;
  screenY: number;
  inView: boolean;
}
import { GatewayQueueArtifact } from './GatewayQueueArtifact';
import { LlmEngineArtifact } from './LlmEngineArtifact';
import { UsersTrafficArtifact } from './UsersTrafficArtifact';
import { WorkerPodsArtifact } from './WorkerPodsArtifact';

export interface SceneCallbacks {
  onComponentPicked?: (id: ComponentId) => void;
  onZoomTierChanged?: (tier: ZoomTier, nearestId: ComponentId | null) => void;
}

export class ChatbotClusterScene {
  public readonly engine: Engine;
  public readonly scene: Scene;
  public readonly cameraRig: CameraRig;

  private readonly artifacts = new Map<ComponentId, BaseArtifact>();
  private readonly conduits: ConduitNetwork;
  private soloId: ComponentId | null = null;
  private lastTier: ZoomTier = 'MACRO';
  private lastNearest: ComponentId | null = null;
  private ecoMode = true; // 30fps cap by default to keep laptops cool & quiet
  private renderPaused = false;
  private lastFrameMs = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly sim: ChatbotScaleEngine,
    private readonly callbacks: SceneCallbacks = {},
  ) {
    this.engine = new Engine(canvas, true, {
      preserveDrawingBuffer: true,
      stencil: true,
      antialias: true,
    });
    this.engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.5));

    this.scene = new Scene(this.engine);
    this.cameraRig = new CameraRig(this.scene, canvas);

    const studio = createStudioEnvironment(this.scene);
    const mats = new StudioMaterialFactory(this.scene);

    const list: BaseArtifact[] = [
      new UsersTrafficArtifact(this.scene, mats, studio.shadowGenerator),
      new GatewayQueueArtifact(this.scene, mats, studio.shadowGenerator),
      new AutoscalerBrainArtifact(this.scene, mats, studio.shadowGenerator),
      new WorkerPodsArtifact(this.scene, mats, studio.shadowGenerator),
      new LlmEngineArtifact(this.scene, mats, studio.shadowGenerator),
    ];

    for (const a of list) {
      this.artifacts.set(a.id, a);
      this.cameraRig.registerComponentFocus(a.id, a.getFocusPoint());
    }

    this.conduits = new ConduitNetwork(this.scene);
    this.buildConduits();
    this.setupPicking();
    window.addEventListener('resize', this.handleResize);
  }

  private buildConduits(): void {
    // 1. Users (Far Left) -> Gateway / Queue (Center)
    this.conduits.add({
      id: 'users-to-gateway',
      label: 'Chat Requests',
      colorHex: STUDIO_COLORS.usersEdge,
      radius: 0.11,
      points: [
        new Vector3(-5.5, 0.34, -0.4),
        new Vector3(-4.65, 0.34, -0.4),
        new Vector3(-3.8, 0.34, -0.4),
      ],
    });

    // 2. Gateway / Queue (Center) -> Worker Pods (Lower Center)
    this.conduits.add({
      id: 'gateway-to-workers',
      label: 'Dispatch / Consume',
      colorHex: STUDIO_COLORS.gatewayQueue,
      radius: 0.11,
      points: [
        new Vector3(-1.0, 0.34, -2.2),
        new Vector3(-0.8, 0.34, -2.9),
        new Vector3(-0.6, 0.34, -3.6),
      ],
    });

    // 3. Control Plane (Top) -> Gateway / Queue (Poll lag / concurrency)
    this.conduits.add({
      id: 'scaler-to-source',
      label: 'Poll Metric',
      colorHex: STUDIO_COLORS.autoscaler,
      radius: 0.095,
      points: [
        new Vector3(-0.5, 0.36, 3.2),
        new Vector3(-1.0, 0.36, 2.3),
        new Vector3(-1.0, 0.36, 1.4),
      ],
    });

    // 4. Control Plane (Top) -> Worker Pods (/scale, curving cleanly past Gateway)
    this.conduits.add({
      id: 'scaler-to-pods',
      label: 'Patch /scale',
      colorHex: STUDIO_COLORS.autoscaler,
      radius: 0.11,
      points: [
        new Vector3(1.8, 0.36, 3.4),
        new Vector3(2.9, 0.36, 0.2),
        new Vector3(2.3, 0.36, -3.6),
      ],
    });

    // 5. Worker Pods (Lower Center) -> vLLM GPU Engine (Far Right)
    this.conduits.add({
      id: 'workers-to-llm',
      label: 'LLM Inference',
      colorHex: STUDIO_COLORS.llmEngine,
      radius: 0.11,
      points: [
        new Vector3(4.1, 0.34, -5.0),
        new Vector3(5.3, 0.34, -4.1),
        new Vector3(5.7, 0.34, -3.2),
      ],
    });

    // 6. vLLM GPU Engine (Far Right) -> Control Plane (Top, Prometheus /metrics)
    this.conduits.add({
      id: 'llm-to-scaler',
      label: 'Prometheus vLLM Metrics',
      colorHex: STUDIO_COLORS.hpaCyan,
      radius: 0.095,
      points: [
        new Vector3(7.4, 0.36, 0.2),
        new Vector3(6.2, 0.36, 3.6),
        new Vector3(2.6, 0.36, 5.0),
      ],
    });

    // 7. vLLM (Right) -> Users (Left) SSE Token Stream return bus along bottom
    this.conduits.add({
      id: 'stream-feedback',
      label: 'SSE Token Stream',
      colorHex: STUDIO_COLORS.workerPods,
      radius: 0.085,
      points: [
        new Vector3(7.6, 0.28, -3.8),
        new Vector3(5.6, 0.28, -8.5),
        new Vector3(-6.2, 0.28, -8.5),
        new Vector3(-8.2, 0.28, -2.1),
      ],
    });
  }

  private setupPicking(): void {
    let downPos: { x: number; y: number } | null = null;
    this.scene.onPointerObservable.add((info) => {
      if (info.type === PointerEventTypes.POINTERDOWN) {
        downPos = { x: info.event.clientX, y: info.event.clientY };
      } else if (info.type === PointerEventTypes.POINTERUP && downPos) {
        const dx = info.event.clientX - downPos.x;
        const dy = info.event.clientY - downPos.y;
        downPos = null;
        if (Math.hypot(dx, dy) > 6) return;
        const pick = this.scene.pick(info.event.clientX, info.event.clientY);
        const cid = pick?.pickedMesh?.metadata?.componentId as ComponentId | undefined;
        if (cid) {
          this.cameraRig.focusComponent(cid, 'micro');
          this.callbacks.onComponentPicked?.(cid);
        }
      }
    });
  }

  public setSoloComponent(id: ComponentId | null): void {
    this.soloId = id;
    for (const [cid, art] of this.artifacts.entries()) {
      art.setSoloVisible(id === null || cid === id);
    }
    this.conduits.setAllVisible(id === null);
    if (id) {
      this.cameraRig.focusComponent(id, 'micro');
    } else {
      this.cameraRig.flyToOverview();
    }
  }

  public getSoloComponent(): ComponentId | null {
    return this.soloId;
  }

  public getProjectedLabels(): ProjectedNodeLabel[] {
    const cssW = this.canvas.clientWidth || window.innerWidth;
    const cssH = this.canvas.clientHeight || window.innerHeight;
    const viewport = this.cameraRig.camera.viewport.toGlobal(cssW, cssH);
    const transform = this.scene.getTransformMatrix();
    const out: ProjectedNodeLabel[] = [];

    for (const art of this.artifacts.values()) {
      const info = art.getLabelInfo();
      const proj = Vector3.Project(info.anchorWorld, Matrix.Identity(), transform, viewport);
      const inView =
        info.visible && proj.z >= 0 && proj.z <= 1 && proj.x >= -120 && proj.x <= cssW + 120 && proj.y >= -80 && proj.y <= cssH + 80;
      out.push({
        ...info,
        screenX: proj.x,
        screenY: proj.y,
        inView,
      });
    }
    return out;
  }

  public exportStudioPng(filename = 'chatbot-scale-3d.png'): void {
    const labels = this.getProjectedLabels();
    const cssW = this.canvas.clientWidth || window.innerWidth;
    const cssH = this.canvas.clientHeight || window.innerHeight;

    Tools.CreateScreenshotUsingRenderTarget(
      this.engine,
      this.cameraRig.camera,
      { precision: 2 },
      (dataUrl) => {
        const img = new Image();
        img.onload = () => {
          const outCanvas = document.createElement('canvas');
          outCanvas.width = img.width;
          outCanvas.height = img.height;
          const ctx = outCanvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0);
            const sx = img.width / cssW;
            const sy = img.height / cssH;
            for (const lbl of labels) {
              if (!lbl.inView) continue;
              const cx = lbl.screenX * sx;
              const by = lbl.screenY * sy;
              ctx.save();
              ctx.font = `600 ${Math.round(12 * sx)}px Inter, sans-serif`;
              const titleW = ctx.measureText(`${lbl.indexLabel}  ${lbl.title}`).width;
              ctx.font = `500 ${Math.round(10.5 * sx)}px "JetBrains Mono", monospace`;
              const statW = ctx.measureText(lbl.status).width;
              const bw = Math.max(titleW, statW) + 34 * sx;
              const bh = 44 * sy;
              const bx = cx - bw / 2;
              const topY = by - bh;

              ctx.fillStyle = 'rgba(12, 14, 20, 0.88)';
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
              ctx.lineWidth = Math.max(1, sx);
              ctx.beginPath();
              ctx.roundRect(bx, topY, bw, bh, 8 * sx);
              ctx.fill();
              ctx.stroke();

              ctx.beginPath();
              ctx.arc(bx + 12 * sx, topY + 15 * sy, 3 * sx, 0, Math.PI * 2);
              ctx.fillStyle = lbl.accent;
              ctx.fill();

              ctx.fillStyle = '#94a3b8';
              ctx.font = `600 ${Math.round(10 * sx)}px "JetBrains Mono", monospace`;
              ctx.fillText(lbl.indexLabel, bx + 20 * sx, topY + 18.5 * sy);

              ctx.fillStyle = '#f3f5f8';
              ctx.font = `600 ${Math.round(12 * sx)}px Inter, sans-serif`;
              ctx.fillText(lbl.title, bx + 38 * sx, topY + 19 * sy);

              ctx.fillStyle = '#9ca3af';
              ctx.font = `500 ${Math.round(10.5 * sx)}px "JetBrains Mono", monospace`;
              ctx.fillText(lbl.status, bx + 12 * sx, topY + 35 * sy);
              ctx.restore();
            }
          }
          const a = document.createElement('a');
          a.href = outCanvas.toDataURL('image/png');
          a.download = filename;
          a.click();
        };
        img.src = dataUrl;
      },
    );
  }

  public setEcoMode(enabled: boolean): void {
    this.ecoMode = enabled;
    this.engine.setHardwareScalingLevel(enabled ? 1 : 1 / Math.min(window.devicePixelRatio || 1, 1.5));
  }

  public isEcoMode(): boolean {
    return this.ecoMode;
  }

  public setRenderPaused(paused: boolean): void {
    this.renderPaused = paused;
  }

  public isRenderPaused(): boolean {
    return this.renderPaused;
  }

  public startRenderLoop(onTick?: (dt: number, snap: ChatbotSimSnapshot) => void): void {
    this.setEcoMode(this.ecoMode);
    this.engine.runRenderLoop(() => {
      // Zero GPU/CPU draw when browser tab is backgrounded or explicitly paused
      if (document.hidden || this.renderPaused) return;

      const now = performance.now();
      if (this.ecoMode && now - this.lastFrameMs < 33) return;
      const dt = this.lastFrameMs > 0 ? Math.min(0.1, (now - this.lastFrameMs) / 1000) : 0.033;
      this.lastFrameMs = now;

      const snap = this.sim.step(dt);
      const pulses = this.sim.drainPulses();

      if (this.soloId === null) {
        this.conduits.setEnabled('llm-to-scaler', snap.stage >= 4);
        this.conduits.emit(pulses);
        this.conduits.update(dt);
      }

      const { tier, nearestId, revealFactor } = this.cameraRig.computeZoomState();
      if (tier !== this.lastTier || nearestId !== this.lastNearest) {
        this.lastTier = tier;
        this.lastNearest = nearestId;
        this.callbacks.onZoomTierChanged?.(tier, nearestId);
      }

      for (const art of this.artifacts.values()) {
        art.update(dt, snap, revealFactor);
      }

      onTick?.(dt, snap);
      this.scene.render();
    });
  }

  private handleResize = (): void => {
    this.engine.resize();
  };

  public dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.scene.dispose();
    this.engine.dispose();
  }
}
