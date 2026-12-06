import {
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from '@babylonjs/core';

export interface HudPanelHandle {
  mesh: Mesh;
  texture: DynamicTexture;
  material: StandardMaterial;
  width: number;
  height: number;
  draw: (fn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => void;
}

export type ArchIconType = 'users' | 'gateway' | 'autoscaler' | 'pods' | 'llm';

export type OfficialIconId =
  | 'users'
  | 'shield-check'
  | 'envoy'
  | 'redis'
  | 'kubernetes'
  | 'keda'
  | 'prometheus'
  | 'k8s-pod'
  | 'vllm';

const ICON_FILES: Record<OfficialIconId, string> = {
  users: './icons/users.svg',
  'shield-check': './icons/shield-check.svg',
  envoy: './icons/envoy.svg',
  redis: './icons/redis.svg',
  kubernetes: './icons/kubernetes.svg',
  keda: './icons/keda.svg',
  prometheus: './icons/prometheus.svg',
  'k8s-pod': './icons/k8s-pod.svg',
  vllm: './icons/vllm.png',
};

const iconImageCache = new Map<OfficialIconId, Promise<HTMLImageElement>>();

function loadOfficialIcon(id: OfficialIconId): Promise<HTMLImageElement> {
  const existing = iconImageCache.get(id);
  if (existing) return existing;
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = ICON_FILES[id];
  });
  iconImageCache.set(id, p);
  return p;
}

/**
 * Renders a real official SVG/PNG software logo inside the circular Liquid Glass orb
 * with a subtle specular meniscus ring and soft ambient glow (no fake hand-drawn shapes).
 */
export function renderOfficialLogoOnPanel(
  panel: HudPanelHandle,
  iconId: OfficialIconId,
  accentHex: string,
): void {
  const paintRing = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.44;
    const ringGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    ringGrad.addColorStop(0, 'rgba(255, 220, 185, 0.85)');
    ringGrad.addColorStop(0.5, 'rgba(241, 245, 249, 0.78)');
    ringGrad.addColorStop(1, 'rgba(147, 197, 253, 0.80)');
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = ringGrad;
    ctx.stroke();
  };

  // Paint crisp ring immediately while image loads
  panel.draw((ctx, w, h) => paintRing(ctx, w, h));

  loadOfficialIcon(iconId)
    .then((img) => {
      panel.draw((ctx, w, h) => {
        paintRing(ctx, w, h);
        const pad = w * 0.21;
        const maxSide = w - pad * 2;
        const aspect = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
        let dw = maxSide;
        let dh = maxSide;
        if (aspect > 1) dh = maxSide / aspect;
        else if (aspect < 1) dw = maxSide * aspect;

        ctx.save();
        ctx.shadowColor = accentHex;
        ctx.shadowBlur = 14;
        ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        ctx.restore();
      });
    })
    .catch(() => {
      // Ring remains cleanly drawn if offline/missing
    });
}

export function createStudioHudPanel(
  scene: Scene,
  name: string,
  parent: TransformNode,
  options: {
    worldWidth: number;
    worldHeight: number;
    texWidth?: number;
    texHeight?: number;
    position: Vector3;
    billboard?: boolean;
    rotation?: Vector3;
  },
): HudPanelHandle {
  const texW = options.texWidth ?? 512;
  const texH = options.texHeight ?? 280;

  const mesh = MeshBuilder.CreatePlane(name, { width: options.worldWidth, height: options.worldHeight }, scene);
  mesh.parent = parent;
  mesh.position.copyFrom(options.position);
  if (options.rotation) mesh.rotation.copyFrom(options.rotation);
  if (options.billboard) mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
  mesh.isPickable = false;

  const texture = new DynamicTexture(`${name}_tex`, { width: texW, height: texH }, scene, false);
  texture.hasAlpha = true;
  texture.anisotropicFilteringLevel = 8;

  const material = new StandardMaterial(`${name}_mat`, scene);
  material.diffuseTexture = texture;
  material.opacityTexture = texture;
  material.emissiveColor = new Color3(1, 1, 1);
  material.specularColor = Color3.Black();
  material.disableLighting = true;
  material.backFaceCulling = false;
  mesh.material = material;

  const draw = (fn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
    const ctx = texture.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, texW, texH);
    fn(ctx, texW, texH);
    texture.update();
  };

  return { mesh, texture, material, width: texW, height: texH, draw };
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Draws a restrained monochrome hairline dark-glass nameplate (style.md §5.2):
 * no heavy gradient rims or decorative neon badge rings.
 */
export function drawMacroNameplate(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  indexLabel: string,
  title: string,
  statusText: string,
  accentHex: string,
): void {
  roundRect(ctx, 6, 8, w - 12, h - 14, 18);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
  ctx.fill();

  roundRect(ctx, 4, 4, w - 8, h - 12, 16);
  ctx.fillStyle = 'rgba(16, 20, 30, 0.90)';
  ctx.fill();

  ctx.lineWidth = 2.2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.stroke();

  // Crisp top specular hairline
  ctx.beginPath();
  ctx.moveTo(22, 5);
  ctx.lineTo(w - 22, 5);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Minimal 8px semantic status dot + plain monospace index (no AI-slop badge ring)
  ctx.beginPath();
  ctx.arc(32, 46, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = accentHex;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 23px "JetBrains Mono", monospace';
  ctx.fillText(indexLabel, 50, 47);

  // Crisp high-legibility white title & light-slate live metric line
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 30px "Inter", sans-serif';
  ctx.fillText(title, 96, 46);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 23px "JetBrains Mono", monospace';
  ctx.fillText(statusText, 32, 102);
}

/**
 * Draws a crisp glowing software-architecture emblem onto a horizontal liquid-glass lens disc
 * (inspired by the warm-amber <-> ice-blue glowing icon inside a smoked glass orb).
 */
export function drawLiquidIconDisc(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  icon: ArchIconType,
  accentHex: string,
): void {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.44;

  // Transparent background so the real 3D Liquid Glass orb shines through!
  // Crisp thin silver-glass specular inner meniscus ring (just like the reference orb)
  const ringGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  ringGrad.addColorStop(0, 'rgba(255, 220, 185, 0.92)');
  ringGrad.addColorStop(0.5, 'rgba(241, 245, 249, 0.85)');
  ringGrad.addColorStop(1, 'rgba(147, 197, 253, 0.85)');
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = 8;
  ctx.strokeStyle = ringGrad;
  ctx.stroke();

  // Warm-amber -> crisp white -> ice-blue glowing icon fill
  const iconGrad = ctx.createLinearGradient(cx + r * 0.4, cy - r * 0.4, cx - r * 0.4, cy + r * 0.4);
  iconGrad.addColorStop(0, '#ff8f5c');
  iconGrad.addColorStop(0.42, '#ffffff');
  iconGrad.addColorStop(1, accentHex);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = iconGrad;
  ctx.strokeStyle = iconGrad;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 18;

  if (icon === 'users') {
    // Sleek paper-plane / prompt dispatch vector (nodding directly to the reference style!)
    ctx.beginPath();
    ctx.moveTo(58, -46);
    ctx.lineTo(-56, -6);
    ctx.lineTo(-10, 12);
    ctx.lineTo(10, 56);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#0c0f15';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(-10, 12);
    ctx.lineTo(28, -22);
    ctx.stroke();
  } else if (icon === 'gateway') {
    // Clean split-stream / router lanes icon
    ctx.lineWidth = 14;
    for (const dy of [-34, 0, 34]) {
      ctx.beginPath();
      ctx.moveTo(-54, dy);
      ctx.lineTo(36, dy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(22, dy - 14);
      ctx.lineTo(44, dy);
      ctx.lineTo(22, dy + 14);
      ctx.stroke();
    }
  } else if (icon === 'autoscaler') {
    // Precision KEDA pulse waveform + orbital arrow
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(0, 0, 54, -Math.PI * 0.75, Math.PI * 0.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-42, 6);
    ctx.lineTo(-16, 6);
    ctx.lineTo(-4, -30);
    ctx.lineTo(12, 28);
    ctx.lineTo(26, 6);
    ctx.lineTo(46, 6);
    ctx.stroke();
  } else if (icon === 'pods') {
    // Clean Kubernetes-style hex cluster nodes
    ctx.lineWidth = 11;
    const drawHex = (hx: number, hy: number, hr: number) => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 6;
        const px = hx + Math.cos(a) * hr;
        const py = hy + Math.sin(a) * hr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    };
    drawHex(0, -30, 22);
    drawHex(-28, 22, 22);
    drawHex(28, 22, 22);
  } else if (icon === 'llm') {
    // Clean GPU / Tensor Core silicon chip emblem
    ctx.lineWidth = 11;
    roundRect(ctx, -36, -36, 72, 72, 14);
    ctx.stroke();
    roundRect(ctx, -16, -16, 32, 32, 6);
    ctx.fill();
    for (const off of [-20, 0, 20]) {
      ctx.beginPath();
      ctx.moveTo(off, -36); ctx.lineTo(off, -58);
      ctx.moveTo(off, 36); ctx.lineTo(off, 58);
      ctx.moveTo(-36, off); ctx.lineTo(-58, off);
      ctx.moveTo(36, off); ctx.lineTo(58, off);
      ctx.stroke();
    }
  }

  ctx.restore();
}
