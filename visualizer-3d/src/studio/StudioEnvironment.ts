import {
  Color3,
  DirectionalLight,
  DynamicTexture,
  HemisphericLight,
  ImageProcessingConfiguration,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  ShadowGenerator,
  StandardMaterial,
  Vector3,
} from '@babylonjs/core';
import { STUDIO_COLORS } from './palette';

export interface StudioRig {
  shadowGenerator: ShadowGenerator;
  floor: Mesh;
}

export function createStudioEnvironment(scene: Scene): StudioRig {
  scene.clearColor = STUDIO_COLORS.bgClear;
  scene.ambientColor = Color3.FromHexString('#c8d3e0');
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = Color3.FromHexString('#dde5ef');
  scene.fogStart = 62;
  scene.fogEnd = 128;

  scene.imageProcessingConfiguration.toneMappingEnabled = true;
  scene.imageProcessingConfiguration.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
  scene.imageProcessingConfiguration.exposure = 0.92;
  scene.imageProcessingConfiguration.contrast = 1.08;

  const hemi = new HemisphericLight('studioHemi', new Vector3(0.2, 1, 0.25), scene);
  hemi.intensity = 0.58;
  hemi.diffuse = Color3.FromHexString('#f8fafc');
  hemi.groundColor = Color3.FromHexString('#7c8da3');

  const keyLight = new DirectionalLight('studioKey', new Vector3(-0.55, -1.0, -0.45).normalize(), scene);
  keyLight.position = new Vector3(24, 38, 18);
  keyLight.intensity = 0.88;
  keyLight.diffuse = Color3.FromHexString('#fffaf2');
  keyLight.specular = Color3.FromHexString('#f1f5f9');

  const fillLight = new DirectionalLight('studioFill', new Vector3(0.7, -0.45, 0.55).normalize(), scene);
  fillLight.position = new Vector3(-24, 16, -16);
  fillLight.intensity = 0.28;
  fillLight.diffuse = Color3.FromHexString('#cfe2ff');

  const shadowGenerator = new ShadowGenerator(1024, keyLight);
  shadowGenerator.usePercentageCloserFiltering = true;
  shadowGenerator.filteringQuality = ShadowGenerator.QUALITY_LOW;
  shadowGenerator.bias = 0.00045;
  shadowGenerator.normalBias = 0.015;
  shadowGenerator.darkness = 0.34;

  const floor = createStudioFloor(scene);
  return { shadowGenerator, floor };
}

function createStudioFloor(scene: Scene): Mesh {
  const floor = MeshBuilder.CreateGround('studioFloor', { width: 130, height: 130, subdivisions: 2 }, scene);
  floor.position.y = -0.02;
  floor.receiveShadows = true;

  const size = 1024;
  const tex = new DynamicTexture('studioGridTex', { width: size, height: size }, scene, true);
  const ctx = tex.getContext() as CanvasRenderingContext2D;

  ctx.fillStyle = '#d9e2ec';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(100, 116, 139, 0.14)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= size; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(71, 85, 105, 0.22)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= size; i += 256) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  tex.uScale = 13;
  tex.vScale = 13;
  tex.anisotropicFilteringLevel = 8;
  tex.update();

  const floorMat = new StandardMaterial('studioFloorMat', scene);
  floorMat.diffuseTexture = tex;
  floorMat.specularColor = Color3.Black();
  floorMat.emissiveColor = Color3.FromHexString('#1e293b').scale(0.08);
  floor.material = floorMat;

  const stagePad = MeshBuilder.CreateBox('clusterStagePad', { width: 32, height: 0.14, depth: 23 }, scene);
  stagePad.position.set(0, -0.06, -0.4);
  stagePad.receiveShadows = true;

  const padMat = new PBRMaterial('stagePadMat', scene);
  padMat.albedoColor = Color3.FromHexString('#e6ecf3');
  padMat.metallic = 0.0;
  padMat.roughness = 0.88;
  stagePad.material = padMat;

  return floor;
}
