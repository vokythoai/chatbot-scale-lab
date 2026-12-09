import './styles.css';
import { ScaleEngine } from './engine/ScaleEngine';
import type { DataMode } from './engine/types';
import { resolveFocus, type StageNumber, TOPOLOGY } from './model/topology';
import { DiagramScene, type FitRequest } from './scene/DiagramScene';
import type { Insets } from './scene/IsoCamera';
import { orientation, setOrientation } from './scene/projection';
import { loadIcons } from './theme/icons';
import { applyCssTheme, PALETTES, type ThemeName } from './theme/palette';
import { Overlay } from './ui/Overlay';

function parseStage(raw: string | null): StageNumber {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? (n as StageNumber) : 1;
}

async function loadFonts(): Promise<void> {
  const faces = ['400 32px Archivo', '500 32px Archivo', '600 32px Archivo', '400 32px "JetBrains Mono"'];
  try {
    await Promise.all(faces.map((f) => document.fonts.load(f)));
  } catch {
    // Canvas labels fall back to the next family in the stack.
  }
  await document.fonts.ready;
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('viz') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui');
  if (!canvas || !uiRoot) return;

  const params = new URLSearchParams(window.location.search);
  const themeParam = params.get('theme');
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let theme: ThemeName = themeParam === 'dark' || themeParam === 'light' ? themeParam : darkQuery.matches ? 'dark' : 'light';
  let stage = parseStage(params.get('stage'));
  let selected: string | null = null;
  applyCssTheme(PALETTES[theme]);

  // Labels draw their brand marks into canvas textures, so icons must be decoded first.
  await Promise.all([loadFonts(), loadIcons()]);

  const engine = new ScaleEngine(stage);
  const scene = new DiagramScene(canvas, { onPick: (id) => select(id) });

  const overlay = new Overlay(uiRoot, canvas, {
    onStage: (s) => setStage(s),
    onMode: (m) => setMode(m),
    onUsers: (n) => engine.setUsers(n),
    onBurst: () => engine.burst(),
    onDrain: () => engine.drain(),
    onAutoWaves: (on) => engine.setAutoWaves(on),
    onPause: (paused) => scene.setRenderPaused(paused),
    onExport: () => {
      void scene.exportPng(`chatbot-scale-stage-0${stage}.png`).then(() => overlay.toast(`Exported stage 0${stage} as a 1600×900 PNG`));
    },
    onEmbed: () => {
      const url = new URL(window.location.href);
      url.search = '';
      url.searchParams.set('stage', String(stage));
      url.searchParams.set('clean', '1');
      url.searchParams.set('fps', '60');
      if (theme === 'dark') url.searchParams.set('theme', 'dark');
      if (selected) url.searchParams.set('focus', selected);
      navigator.clipboard?.writeText(url.toString()).then(
        () => overlay.toast('Embed URL copied'),
        () => overlay.toast(url.toString()),
      );
    },
    onTheme: (t) => setTheme(t),
    onSelect: (id) => select(id),
    onLayoutChange: () => refit(),
  });
  const wantedOrientation = () => (window.innerHeight > window.innerWidth && window.innerWidth <= 720 ? 'portrait' : 'landscape');

  function baseInsets(): Insets {
    // Clean embeds keep only the title chip, which `obstacles()` reports.
    if (overlay.isClean()) return { top: 12, right: 12, bottom: 12, left: 12 };
    const rect = (sel: string) => uiRoot!.querySelector(sel)?.getBoundingClientRect();
    if (orientation === 'portrait') {
      // Phones: keep the request path between the stage header and the bottom bar; the rest pans.
      const head = rect('.stage-head');
      const foot = rect('.foot');
      return { top: (head?.bottom ?? 0) + 8, right: 8, bottom: window.innerHeight - (foot?.top ?? window.innerHeight) + 8, left: 8 };
    }
    const top = rect('.topbar')?.bottom ?? 0;
    const rail = rect('.rail');
    const wide = window.innerWidth > 720;
    return {
      top: top + 8,
      right: wide && rail ? window.innerWidth - rail.left + 8 : 12,
      bottom: 12,
      left: 12,
    };
  }

  function fitRequest(): FitRequest {
    return {
      base: baseInsets(),
      obstacles: orientation === 'portrait' ? [] : overlay.obstacles(),
      clean: overlay.isClean(),
    };
  }

  function refit(): void {
    if (wantedOrientation() !== orientation) {
      rebuild();
      return;
    }
    scene.refit(fitRequest());
  }

  function rebuild(): void {
    setOrientation(wantedOrientation());
    scene.build(TOPOLOGY[stage], engine.paths, PALETTES[theme], fitRequest());
    scene.setSelected(selected);
  }

  function select(id: string | null): void {
    selected = id;
    scene.setSelected(id);
    overlay.select(id);
  }

  function setStage(next: StageNumber, fromEngine = false): void {
    if (next === stage && !fromEngine) return;
    stage = next;
    if (!fromEngine) engine.setStage(next);
    selected = null;
    overlay.setStage(next);
    overlay.select(null);
    rebuild();
    const url = new URL(window.location.href);
    url.searchParams.set('stage', String(next));
    url.searchParams.delete('focus');
    window.history.replaceState(null, '', url);
  }

  function setMode(mode: DataMode): void {
    engine.setMode(mode);
    overlay.setMode(mode);
  }

  function setTheme(next: ThemeName): void {
    if (next === theme) return;
    theme = next;
    applyCssTheme(PALETTES[theme]);
    overlay.setTheme(theme);
    rebuild();
  }

  engine.onStageChange = (s) => setStage(s, true);

  overlay.setStage(stage);
  overlay.setTheme(theme);
  overlay.setMode('simulation');
  overlay.setUsers(engine.manualUsers);
  rebuild();
  if (params.get('clean') === '1') overlay.setClean(true);

  if (params.get('mode') === 'live') setMode('live');
  if (params.get('fps') === '60' || params.get('eco') === '0') scene.setEcoMode(false);
  scene.setReducedMotion(motionQuery.matches);
  motionQuery.addEventListener('change', (e) => scene.setReducedMotion(e.matches));
  if (!themeParam) darkQuery.addEventListener('change', (e) => setTheme(e.matches ? 'dark' : 'light'));

  const focus = resolveFocus(stage, params.get('focus'));
  if (focus) {
    select(focus);
    if (params.get('solo') === '1') scene.setSolo(focus);
    scene.focusNode(focus, params.get('solo') === '1' ? 2.6 : 1.8);
  }

  window.addEventListener('message', (ev) => {
    const msg = ev.data as { type?: string; theme?: string } | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'viz-pause') scene.setRenderPaused(true);
    else if (msg.type === 'viz-resume') scene.setRenderPaused(overlay.isPausedByUser());
    else if (msg.type === 'viz-theme' && (msg.theme === 'light' || msg.theme === 'dark')) setTheme(msg.theme);
  });

  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => refit());
  });

  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.isContentEditable) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'h' || e.key === 'H') overlay.setClean(!overlay.isClean());
    else if (e.key >= '1' && e.key <= '5' && !(t && t.getAttribute('role') === 'tab')) setStage(Number(e.key) as StageNumber);
  });

  let uiTimer = 0;
  scene.startRenderLoop((dt) => {
    engine.step(dt);
    engine.drainFlows((p) => scene.spawn(p));
    scene.update(dt, engine.state);
    uiTimer += dt;
    if (uiTimer >= 0.1) {
      uiTimer = 0;
      overlay.update(engine.state);
    }
  });
}

void bootstrap();
