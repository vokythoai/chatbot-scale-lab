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
  material.emissiveColor = new Color3(0.92, 0.92, 0.92);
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

export function drawMacroNameplate(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  indexLabel: string,
  title: string,
  statusText: string,
  accentHex: string,
): void {
  roundRect(ctx, 8, 10, w - 16, h - 18, 22);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.fill();

  roundRect(ctx, 6, 4, w - 12, h - 16, 20);
  ctx.fillStyle = 'rgba(248, 250, 252, 0.96)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  // Number badge
  roundRect(ctx, 18, 18, 56, h - 44, 14);
  ctx.fillStyle = accentHex;
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 28px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(indexLabel, 46, (h - 8) / 2);

  // Title & live metric line
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 28px "Inter", sans-serif';
  ctx.fillText(title, 88, 44);

  ctx.fillStyle = '#334155';
  ctx.font = '600 22px "JetBrains Mono", monospace';
  ctx.fillText(statusText, 88, 86);
}
