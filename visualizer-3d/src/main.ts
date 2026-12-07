import './styles.css';
import { ChatbotClusterScene } from './artifacts/ChatbotClusterScene';
import { ChatbotScaleEngine } from './engine/ChatbotScaleEngine';
import type { ComponentId, StageNumber } from './engine/types';
import { StudioOverlay } from './ui/StudioOverlay';

const VALID_COMPONENTS = new Set<ComponentId>([
  'users-edge',
  'gateway-queue',
  'autoscaler-brain',
  'worker-pods',
  'llm-engine',
]);

function bootstrap(): void {
  const canvas = document.getElementById('renderCanvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('uiRoot') as HTMLElement | null;
  if (!canvas || !uiRoot) return;

  const sim = new ChatbotScaleEngine();
  let overlay!: StudioOverlay;

  const cluster = new ChatbotClusterScene(canvas, sim, {
    onComponentPicked: (id) => overlay.onExternalComponentPicked(id),
    onZoomTierChanged: (tier) => overlay.onZoomTierChanged(tier),
  });

  overlay = new StudioOverlay(uiRoot, sim, cluster);
  sim.onLiveStageChange = (st) => overlay.syncStageUI(st);

  // Support deep-link / embed query params (?stage=4&clean=1&focus=llm-engine&solo=1&mode=live)
  const params = new URLSearchParams(window.location.search);
  const stageParam = Number(params.get('stage'));
  if (Number.isInteger(stageParam) && stageParam >= 1 && stageParam <= 5) {
    sim.setStage(stageParam as StageNumber);
    overlay.syncStageUI(stageParam as StageNumber);
  }
  if (params.get('mode') === 'live') {
    sim.setMode('live');
    overlay.syncModeUI('live');
  }
  if (params.get('clean') === '1') {
    overlay.setCleanMode(true);
  }
  if (params.get('fps') === '60' || params.get('eco') === '0') {
    cluster.setEcoMode(false);
    overlay.syncEcoUI(false);
  }

  // Allow host embeds (e.g. blog articles) to pause/resume rendering when scrolled offscreen
  window.addEventListener('message', (ev) => {
    const msg = ev.data as { type?: string } | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'viz-pause') {
      cluster.setRenderPaused(true);
    } else if (msg.type === 'viz-resume') {
      cluster.setRenderPaused(false);
    }
  });
  const focusParam = params.get('focus') as ComponentId | null;
  if (focusParam && VALID_COMPONENTS.has(focusParam)) {
    if (params.get('solo') === '1') {
      cluster.setSoloComponent(focusParam);
    } else {
      cluster.cameraRig.focusComponent(focusParam, 'micro');
    }
    overlay.onExternalComponentPicked(focusParam);
  }

  let uiTimer = 0;
  cluster.startRenderLoop((dt, snap) => {
    uiTimer += dt;
    if (uiTimer >= 0.1) {
      uiTimer = 0;
      overlay.updateFromSnapshot(snap);
    }
  });
}

bootstrap();
