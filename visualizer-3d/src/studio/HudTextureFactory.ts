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
 * Draws a sleek obsidian liquid-glass floating nameplate with dual-tone specular edge.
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
  // Soft drop shadow glow
  roundRect(ctx, 8, 10, w - 16, h - 18, 28);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  ctx.fill();

  // Smoked liquid glass body
  const bgGrad = ctx.createLinearGradient(0, 0, w, h);
  bgGrad.addColorStop(0, 'rgba(26, 32, 46, 0.90)');
  bgGrad.addColorStop(0.5, 'rgba(13, 17, 26, 0.92)');
  bgGrad.addColorStop(1, 'rgba(20, 26, 38, 0.90)');
  roundRect(ctx, 6, 4, w - 12, h - 16, 28);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  // Chromatic glass rim border (warm specular -> silver -> accent)
  const rimGrad = ctx.createLinearGradient(0, 0, w, h);
  rimGrad.addColorStop(0, 'rgba(255, 200, 150, 0.65)');
  rimGrad.addColorStop(0.35, 'rgba(255, 255, 255, 0.35)');
  rimGrad.addColorStop(1, accentHex);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = rimGrad;
  ctx.stroke();

  // Circular/pill liquid-glass index medallion
  const cx = 48;
  const cy = (h - 8) / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 30, 0, Math.PI * 2);
  const badgeGrad = ctx.createRadialGradient(cx - 10, cy - 10, 4, cx, cy, 32);
  badgeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.25)');
  badgeGrad.addColorStop(1, 'rgba(15, 23, 42, 0.72)');
  ctx.fillStyle = badgeGrad;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 24px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(indexLabel, cx, cy + 1);

  // Title & live metric line
  ctx.textAlign = 'left';
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 27px "Inter", sans-serif';
  ctx.fillText(title, 94, 44);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 21px "JetBrains Mono", monospace';
  ctx.fillText(statusText, 94, 86);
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

  // Smoked translucent circle background
  const discGrad = ctx.createRadialGradient(cx - r * 0.25, cy - r * 0.25, r * 0.1, cx, cy, r);
  discGrad.addColorStop(0, 'rgba(52, 60, 78, 0.85)');
  discGrad.addColorStop(0.7, 'rgba(16, 20, 30, 0.92)');
  discGrad.addColorStop(1, 'rgba(8, 10, 16, 0.95)');
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = discGrad;
  ctx.fill();

  // Bright silver-glass specular bezel ring
  const ringGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  ringGrad.addColorStop(0, 'rgba(255, 212, 168, 0.92)');
  ringGrad.addColorStop(0.45, 'rgba(241, 245, 249, 0.88)');
  ringGrad.addColorStop(1, accentHex);
  ctx.lineWidth = 10;
  ctx.strokeStyle = ringGrad;
  ctx.stroke();

  // Warm-amber -> white -> ice-blue/accent glowing icon fill
  const iconGrad = ctx.createLinearGradient(cx + r * 0.4, cy - r * 0.4, cx - r * 0.4, cy + r * 0.4);
  iconGrad.addColorStop(0, '#ff8f5c');
  iconGrad.addColorStop(0.42, '#f8fafc');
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
