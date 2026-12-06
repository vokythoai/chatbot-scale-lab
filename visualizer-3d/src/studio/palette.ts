import { Color3, Color4, PBRMaterial, Scene, StandardMaterial } from '@babylonjs/core';

export const STUDIO_COLORS = {
  bgClear: new Color4(0.867, 0.898, 0.937, 1), // #dde5ef soft matte studio backdrop
  floorBase: '#d9e2ec',

  // Architectural ceramic & brushed aluminum neutrals
  ceramicWhite: '#e6ecf2',
  ceramicWarm: '#dce4ed',
  aluminum: '#9aa8ba',
  slateDark: '#334155',
  slateInk: '#0f172a',
  slateMuted: '#64748b',

  // Refined editorial accents
  usersEdge: '#4f46e5',       // Indigo
  guardrails: '#059669',      // Emerald Shield
  gatewayQueue: '#0f766e',    // Architectural Teal
  autoscaler: '#d95b16',      // KEDA Terracotta-Orange
  hpaCyan: '#0284c7',         // Precision Sky-Blue
  workerPods: '#059669',      // Crisp Emerald
  pausePod: '#7c3aed',        // Violet Over-provisioning Buffer
  llmEngine: '#2563eb',       // Cobalt GPU Rack

  // Status semantics
  pending: '#d97706',
  creating: '#2563eb',
  running: '#059669',
  terminating: '#dc2626',
  danger: '#dc2626',
} as const;

export function hex(h: string): Color3 {
  return Color3.FromHexString(h);
}

export class StudioMaterialFactory {
  private cache = new Map<string, PBRMaterial | StandardMaterial>();

  constructor(private readonly scene: Scene) {}

  public ceramic(name: string, colorHex: string = STUDIO_COLORS.ceramicWhite): PBRMaterial {
    const key = `ceramic:${name}:${colorHex}`;
    const existing = this.cache.get(key);
    if (existing) return existing as PBRMaterial;

    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = hex(colorHex);
    mat.metallic = 0.02;
    mat.roughness = 0.72;
    this.cache.set(key, mat);
    return mat;
  }

  public metal(name: string, colorHex: string = STUDIO_COLORS.aluminum, roughness = 0.44): PBRMaterial {
    const key = `metal:${name}:${colorHex}:${roughness}`;
    const existing = this.cache.get(key);
    if (existing) return existing as PBRMaterial;

    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = hex(colorHex);
    mat.metallic = 0.32;
    mat.roughness = roughness;
    this.cache.set(key, mat);
    return mat;
  }

  public accent(name: string, colorHex: string, emissiveStrength = 0.06, unique = false): PBRMaterial {
    const key = unique ? `accent:${name}:${Math.random()}` : `accent:${name}:${colorHex}:${emissiveStrength}`;
    if (!unique) {
      const existing = this.cache.get(key);
      if (existing) return existing as PBRMaterial;
    }

    const c = hex(colorHex);
    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = c;
    mat.emissiveColor = c.scale(Math.min(0.14, emissiveStrength));
    mat.metallic = 0.08;
    mat.roughness = 0.42;
    if (!unique) this.cache.set(key, mat);
    return mat;
  }

  public cutawayShell(name: string, tintHex: string, initialAlpha = 0.88): PBRMaterial {
    const mat = new PBRMaterial(`shell:${name}`, this.scene);
    mat.albedoColor = Color3.Lerp(hex('#e2e8f0'), hex(tintHex), 0.16);
    mat.metallic = 0.03;
    mat.roughness = 0.42;
    mat.alpha = initialAlpha;
    mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    mat.backFaceCulling = true;
    mat.needDepthPrePass = true;
    return mat;
  }

  public glass(name: string, tintHex: string = '#cbd5e1', alpha = 0.28): PBRMaterial {
    const mat = new PBRMaterial(`glass:${name}`, this.scene);
    mat.albedoColor = Color3.Lerp(hex('#e2e8f0'), hex(tintHex), 0.28);
    mat.metallic = 0.05;
    mat.roughness = 0.22;
    mat.alpha = alpha;
    mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    mat.backFaceCulling = false;
    return mat;
  }

  public led(name: string, colorHex: string, intensity = 0.35): StandardMaterial {
    const mat = new StandardMaterial(`led:${name}`, this.scene);
    const c = hex(colorHex);
    mat.diffuseColor = c;
    mat.emissiveColor = c.scale(Math.min(0.45, intensity * 0.55));
    mat.specularColor = Color3.FromHexString('#334155');
    return mat;
  }
}
