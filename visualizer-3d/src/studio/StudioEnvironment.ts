import {
  Color3,
  DirectionalLight,
  DynamicTexture,
  Engine,
  HemisphericLight,
  ImageProcessingConfiguration,
  Mesh,
  MeshBuilder,
  RawCubeTexture,
  RenderTargetTexture,
  Scene,
  ShadowGenerator,
  StandardMaterial,
  Texture,
  Vector3,
} from '@babylonjs/core';
import { STUDIO_COLORS } from './palette';

export interface StudioRig {
  shadowGenerator: ShadowGenerator;
  floor: Mesh;
}

/**
 * Generates a lightweight 32x32 procedural chromatic studio cubemap (warm amber/gold
 * left softbox + cool ice-blue right softbox + crisp overhead highlight) so PBR
 * liquid-glass bezels and clearcoat domes shimmer realistically with zero external HDR files.
 */
function createChromaticLiquidEnv(scene: Scene): RawCubeTexture {
  const size = 32;
  const faceData: ArrayBufferView[] = [];

  // Cube face order in Babylon RawCubeTexture: +X, -X, +Y, -Y, +Z, -Z
  const faceDirs: Array<(u: number, v: number) => [number, number, number]> = [
    (u, v) => [1, -v, -u],  // +X
    (u, v) => [-1, -v, u],  // -X
    (u, v) => [u, 1, v],    // +Y
    (u, v) => [u, -1, -v],  // -Y
    (u, v) => [u, -v, 1],   // +Z
    (u, v) => [-u, -v, -1], // -Z
  ];

  const amberDir = new Vector3(-0.72, 0.45, 0.52).normalize();
  const iceDir = new Vector3(0.68, 0.38, -0.62).normalize();
  const topDir = new Vector3(0.05, 0.98, 0.18).normalize();
  const dir = new Vector3();

  for (let f = 0; f < 6; f++) {
    const buf = new Uint8Array(size * size * 4);
    const mapDir = faceDirs[f];
    for (let y = 0; y < size; y++) {
      const v = (y / (size - 1)) * 2 - 1;
      for (let x = 0; x < size; x++) {
        const u = (x / (size - 1)) * 2 - 1;
        const [dx, dy, dz] = mapDir(u, v);
        dir.set(dx, dy, dz).normalize();

        // Base dark studio cavity
        let r = 8;
        let g = 11;
        let b = 18;

        // Warm amber-coral rim softbox
        const aDot = Math.max(0, Vector3.Dot(dir, amberDir));
        const aGlow = Math.pow(aDot, 4.5);
        r += aGlow * 245;
        g += aGlow * 145;
        b += aGlow * 82;

        // Cool ice-blue specular softbox
        const iDot = Math.max(0, Vector3.Dot(dir, iceDir));
        const iGlow = Math.pow(iDot, 4.0);
        r += iGlow * 115;
        g += iGlow * 195;
        b += iGlow * 255;

        // Overhead white studio ring light
        const tDot = Math.max(0, Vector3.Dot(dir, topDir));
        const tGlow = Math.pow(tDot, 10.0);
        r += tGlow * 220;
        g += tGlow * 230;
        b += tGlow * 245;

        // Subtle horizon chrome band for glass edges
        const horizon = Math.exp(-Math.pow((dir.y - 0.12) * 5.2, 2));
        r += horizon * 55;
        g += horizon * 68;
        b += horizon * 88;

        const idx = (y * size + x) * 4;
        buf[idx] = Math.min(255, Math.round(r));
        buf[idx + 1] = Math.min(255, Math.round(g));
        buf[idx + 2] = Math.min(255, Math.round(b));
        buf[idx + 3] = 255;
      }
    }
    faceData.push(buf);
  }

  const tex = new RawCubeTexture(
    scene,
    faceData,
    size,
    Engine.TEXTUREFORMAT_RGBA,
    Engine.TEXTURETYPE_UNSIGNED_BYTE,
    false,
    false,
    Engine.TEXTURE_TRILINEAR_SAMPLINGMODE,
  );
  tex.level = 1.15;
  return tex;
}

export function createStudioEnvironment(scene: Scene): StudioRig {
  scene.clearColor = STUDIO_COLORS.bgClear;
  scene.ambientColor = Color3.FromHexString('#0b101b');
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = Color3.FromHexString('#050608');
  scene.fogStart = 54;
  scene.fogEnd = 112;

  scene.environmentTexture = createChromaticLiquidEnv(scene);
  scene.environmentIntensity = 1.25;

  scene.imageProcessingConfiguration.toneMappingEnabled = true;
  scene.imageProcessingConfiguration.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
  scene.imageProcessingConfiguration.exposure = 1.15;
  scene.imageProcessingConfiguration.contrast = 1.14;

  // Soft overhead skylight
  const hemi = new HemisphericLight('studioHemi', new Vector3(0.1, 1, 0.2), scene);
  hemi.intensity = 0.42;
  hemi.diffuse = Color3.FromHexString('#e2e8f0');
  hemi.groundColor = Color3.FromHexString('#090c14');

  // Warm amber-white key light (creates liquid glass specular edge)
  const keyLight = new DirectionalLight('studioKey', new Vector3(-0.55, -0.95, -0.45).normalize(), scene);
  keyLight.position = new Vector3(24, 34, 18);
  keyLight.intensity = 1.15;
  keyLight.diffuse = Color3.FromHexString('#ffe7d1');
  keyLight.specular = Color3.FromHexString('#ffbd85');

  // Cool ice-blue rim counter-light (creates dual chromatic glass reflection)
  const rimLight = new DirectionalLight('studioRim', new Vector3(0.68, -0.42, 0.58).normalize(), scene);
  rimLight.position = new Vector3(-24, 16, -18);
  rimLight.intensity = 0.78;
  rimLight.diffuse = Color3.FromHexString('#7cc6ff');
  rimLight.specular = Color3.FromHexString('#bae6fd');

  const shadowGenerator = new ShadowGenerator(1024, keyLight);
  shadowGenerator.usePercentageCloserFiltering = true;
  shadowGenerator.filteringQuality = ShadowGenerator.QUALITY_LOW;
  shadowGenerator.bias = 0.00045;
  shadowGenerator.normalBias = 0.015;
  shadowGenerator.darkness = 0.55;
  const shadowMap = shadowGenerator.getShadowMap();
  if (shadowMap) {
    shadowMap.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
  }

  const floor = createDotMatrixFloor(scene);
  return { shadowGenerator, floor };
}

function createDotMatrixFloor(scene: Scene): Mesh {
  const floor = MeshBuilder.CreateGround('studioFloor', { width: 140, height: 140, subdivisions: 2 }, scene);
  floor.position.y = -0.02;
  floor.receiveShadows = true;

  // Bold dark obsidian dot-matrix canvas matching reference liquid-glass screenshot
  const size = 512;
  const tex = new DynamicTexture('obsidianDotTex', { width: size, height: size }, scene, false);
  const ctx = tex.getContext() as CanvasRenderingContext2D;

  ctx.fillStyle = '#05070b';
  ctx.fillRect(0, 0, size, size);

  const step = 64;
  for (let y = step / 2; y < size; y += step) {
    for (let x = step / 2; x < size; x += step) {
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fillStyle = '#242b38';
      ctx.fill();
    }
  }

  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  tex.uScale = 14;
  tex.vScale = 14;
  tex.anisotropicFilteringLevel = 8;
  tex.update();

  const floorMat = new StandardMaterial('studioFloorMat', scene);
  floorMat.diffuseTexture = tex;
  floorMat.emissiveTexture = tex;
  floorMat.emissiveColor = new Color3(1, 1, 1);
  floorMat.specularColor = Color3.Black();
  floorMat.disableLighting = true;
  floorMat.fogEnabled = false;
  floor.material = floorMat;

  return floor;
}
