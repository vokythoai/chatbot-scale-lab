import {
  Color3,
  Effect,
  Mesh,
  Scene,
  ShaderMaterial,
  Vector3,
  VertexData,
} from '@babylonjs/core';
import { hex } from './palette';

const VERT_SHADER = `
precision highp float;

attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;

uniform mat4 world;
uniform mat4 worldViewProjection;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;
varying vec2 vUv;

void main(void) {
  vec4 wp = world * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(world) * normal);
  vLocalPos = position;
  vUv = uv;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

/**
 * True Liquid Glass Fragment Shader:
 * - Translucent smoked obsidian interior so the dot-matrix floor visibly shows through
 * - Grazing-angle Fresnel rim brightening with warm-amber & cool-ice chromatic dispersion
 * - Crisp dual specular clearcoat crescents simulating thick curved optical glass
 */
const FRAG_SHADER = `
precision highp float;

uniform vec3 cameraPosition;
uniform vec3 uAccent;
uniform float uBaseAlpha;
uniform float uRimStrength;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;
varying vec2 vUv;

void main(void) {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);

  // Broad glossy Fresnel curve: crystal-clear smoked center -> thick wet liquid-glass rim
  float fresnel = pow(1.0 - ndotv, 1.85);
  float sharpEdge = pow(1.0 - ndotv, 3.8);

  // Two opposing chromatic studio softboxes matching reference liquid-glass dispersion
  vec3 Lwarm = normalize(vec3(-0.82, 0.35, 0.45)); // Warm amber-coral rim left/top
  vec3 Lcool = normalize(vec3(0.42, 0.32, -0.85)); // Cool ice-blue rim opposite
  vec3 Ltop  = normalize(vec3(-0.22, 0.94, 0.25)); // Overhead studio softbox

  vec3 Hwarm = normalize(Lwarm + V);
  vec3 Hcool = normalize(Lcool + V);
  vec3 Htop  = normalize(Ltop + V);

  float specWarm = pow(max(dot(N, Hwarm), 0.0), 18.0);
  float specCool = pow(max(dot(N, Hcool), 0.0), 18.0);
  float specTop  = pow(max(dot(N, Htop), 0.0), 48.0);

  // Strong directional chromatic dispersion along the curved bevel perimeter
  float warmMask = smoothstep(-0.2, 0.8, dot(N, Lwarm));
  float coolMask = smoothstep(-0.2, 0.8, dot(N, Lcool));
  float sideDark = smoothstep(0.15, 0.9, dot(N, normalize(vec3(0.75, -0.05, 0.65))));

  vec3 warmColor = vec3(1.00, 0.58, 0.26); // Rich liquid amber-gold
  vec3 coolColor = vec3(0.50, 0.82, 1.00); // Crisp liquid ice-blue
  vec3 silverRim = vec3(0.96, 0.98, 1.00);

  // Subtle smoked glass interior tint so dot-matrix floor & components shine through
  vec3 glassBody = mix(vec3(0.05, 0.06, 0.10), uAccent * 0.24, 0.32);

  // Thick juicy chromatic dispersion wrapped around the curved glass bezel
  vec3 dispersion =
      warmColor * (fresnel * warmMask * 2.1 + specWarm * 1.45) +
      coolColor * (fresnel * coolMask * 1.85 + specCool * 1.25) +
      uAccent   * (fresnel * 0.65);

  // Crisp silver-white optical rim crescent (like thick curved watch crystal / iOS liquid glass)
  vec3 rimHighlight = silverRim * (sharpEdge * 1.9 + specTop * 1.25);

  // High-contrast obsidian shadow quadrant on opposite side
  vec3 color = glassBody + (dispersion + rimHighlight) * uRimStrength * (1.0 - sideDark * 0.42);

  // Subtle translucent wet lens sheen across the top
  float topMask = smoothstep(0.60, 0.98, N.y);
  color += mix(warmColor, coolColor, clamp(vUv.x, 0.0, 1.0)) * topMask * 0.11;

  // Transparent smoked center (~0.24) so dot-matrix & encased modules shine clearly through;
  // bright glossy rim (~0.98) at grazing angles!
  float alpha = clamp(
    uBaseAlpha + fresnel * 0.82 + sharpEdge * 0.40 + (specWarm + specCool + specTop) * 0.60,
    0.16,
    0.98
  );

  gl_FragColor = vec4(color, alpha);
}
`;

let shaderRegistered = false;

function ensureLiquidGlassShader(): void {
  if (shaderRegistered) return;
  Effect.ShadersStore['liquidGlassVertexShader'] = VERT_SHADER;
  Effect.ShadersStore['liquidGlassFragmentShader'] = FRAG_SHADER;
  shaderRegistered = true;
}

export function createLiquidGlassMaterial(
  scene: Scene,
  name: string,
  accentHex: string,
  options: { baseAlpha?: number; rimStrength?: number } = {},
): ShaderMaterial {
  ensureLiquidGlassShader();

  const mat = new ShaderMaterial(
    `liquidGlassMat_${name}`,
    scene,
    { vertex: 'liquidGlass', fragment: 'liquidGlass' },
    {
      attributes: ['position', 'normal', 'uv'],
      uniforms: [
        'world',
        'worldViewProjection',
        'cameraPosition',
        'uAccent',
        'uBaseAlpha',
        'uRimStrength',
      ],
      needAlphaBlending: true,
    },
  );

  const accent = hex(accentHex);
  mat.setColor3('uAccent', accent);
  mat.setFloat('uBaseAlpha', options.baseAlpha ?? 0.14);
  mat.setFloat('uRimStrength', options.rimStrength ?? 1.25);
  mat.backFaceCulling = true;
  mat.needDepthPrePass = false;
  mat.disableDepthWrite = true;
  mat.alphaMode = 2; // ALPHA_COMBINE

  scene.onBeforeRenderObservable.add(() => {
    if (scene.activeCamera) {
      mat.setVector3('cameraPosition', scene.activeCamera.globalPosition);
    }
  });

  return mat;
}

/**
 * Generates a single seamless, smoothly rounded 3D stadium/pill glass cushion mesh
 * with analytical smooth normals across its entire bevelled perimeter and gently domed lens top.
 * Zero hard box corners, zero tube/box seams!
 */
export function createLiquidPillMesh(
  scene: Scene,
  name: string,
  width: number,
  depth: number,
  height = 0.56,
): Mesh {
  const cornerR = Math.min(depth * 0.5, width * 0.5);
  const straightHalfX = Math.max(0, width * 0.5 - cornerR);
  const straightHalfZ = Math.max(0, depth * 0.5 - cornerR);

  // Sample N smooth points around the 2D stadium perimeter with exact outward 2D normals
  const ringPts: Array<{ x: number; z: number; nx: number; nz: number }> = [];
  const segsPerCorner = 14;
  const corners = [
    { cx: straightHalfX, cz: straightHalfZ, a0: 0 },
    { cx: -straightHalfX, cz: straightHalfZ, a0: Math.PI * 0.5 },
    { cx: -straightHalfX, cz: -straightHalfZ, a0: Math.PI },
    { cx: straightHalfX, cz: -straightHalfZ, a0: Math.PI * 1.5 },
  ];
  for (const c of corners) {
    for (let i = 0; i < segsPerCorner; i++) {
      const a = c.a0 + (i / segsPerCorner) * (Math.PI * 0.5);
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      ringPts.push({ x: c.cx + nx * cornerR, z: c.cz + nz * cornerR, nx, nz });
    }
  }
  const N = ringPts.length;

  // Vertical profile from bottom bevel -> thick smooth curved glass edge -> top bevel -> gently domed lens
  const bevel = Math.min(height * 0.48, cornerR * 0.48);
  const halfH = height * 0.5;
  const profile: Array<{ inset: number; y: number; nr: number; ny: number }> = [];

  // Bottom bevel (5 steps)
  for (let i = 0; i <= 4; i++) {
    const t = (i / 4) * (Math.PI * 0.5);
    const inset = bevel * (1 - Math.sin(t));
    const y = -halfH + bevel * (1 - Math.cos(t));
    profile.push({ inset, y, nr: Math.sin(t), ny: -Math.cos(t) });
  }
  // Top bevel (8 steps for buttery smooth specular Fresnel highlight)
  for (let i = 0; i <= 8; i++) {
    const t = (i / 8) * (Math.PI * 0.5);
    const inset = bevel * (1 - Math.cos(t));
    const y = halfH - bevel * (1 - Math.sin(t));
    profile.push({ inset, y, nr: Math.cos(t), ny: Math.sin(t) });
  }
  // Gently curved optical dome step inward so top catches a soft lens sheen
  profile.push({ inset: bevel + Math.min(0.45, cornerR * 0.25), y: halfH + 0.035, nr: 0.08, ny: 0.996 });

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const R = profile.length;
  for (let r = 0; r < R; r++) {
    const prof = profile[r];
    for (let i = 0; i < N; i++) {
      const p = ringPts[i];
      const px = p.x - p.nx * prof.inset;
      const pz = p.z - p.nz * prof.inset;
      const py = prof.y + halfH + 0.04; // sit just above floor

      const n = new Vector3(p.nx * prof.nr, prof.ny, p.nz * prof.nr).normalize();
      positions.push(px, py, pz);
      normals.push(n.x, n.y, n.z);
      uvs.push(px / Math.max(width, 1) + 0.5, pz / Math.max(depth, 1) + 0.5);
    }
  }

  // Side & bevel quads
  for (let r = 0; r < R - 1; r++) {
    for (let i = 0; i < N; i++) {
      const next = (i + 1) % N;
      const a = r * N + i;
      const b = r * N + next;
      const c = (r + 1) * N + next;
      const d = (r + 1) * N + i;
      indices.push(a, c, b);
      indices.push(a, d, c);
    }
  }

  // Top center vertex (gentle optical lens crown)
  const topCenterIdx = positions.length / 3;
  positions.push(0, height + 0.09, 0);
  normals.push(0, 1, 0);
  uvs.push(0.5, 0.5);

  const topRingStart = (R - 1) * N;
  for (let i = 0; i < N; i++) {
    const next = (i + 1) % N;
    indices.push(topCenterIdx, topRingStart + next, topRingStart + i);
  }

  // Bottom center vertex
  const botCenterIdx = positions.length / 3;
  positions.push(0, 0.04, 0);
  normals.push(0, -1, 0);
  uvs.push(0.5, 0.5);

  for (let i = 0; i < N; i++) {
    const next = (i + 1) % N;
    indices.push(botCenterIdx, i, next);
  }

  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.uvs = uvs;
  vd.indices = indices;
  vd.applyToMesh(mesh, false);
  return mesh;
}

export function setLiquidGlassColor(mat: ShaderMaterial, accentHex: string): void {
  mat.setColor3('uAccent', Color3.FromHexString(accentHex));
}
