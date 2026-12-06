import { Color3, Color4, PBRMaterial, Scene, StandardMaterial } from '@babylonjs/core';

export const STUDIO_COLORS = {
  // Deep obsidian backdrop matching dark liquid-glass aesthetic
  bgClear: new Color4(0.02, 0.024, 0.032, 1), // #050608
  floorBase: '#050608',

  // Smoked obsidian & liquid-silver neutrals
  obsidianCore: '#0c0f15',
  obsidianGlass: '#121722',
  silverRim: '#cbd5e1',
  chromeHighlight: '#f1f5f9',
  slateDark: '#1e293b',
  slateInk: '#f8fafc',
  slateMuted: '#94a3b8',

  // Chromatic software-architecture accents (warm amber / ice-blue / emerald / teal — zero violet)
  usersEdge: '#60a5fa',       // Luminous Ice-Blue
  guardrails: '#34d399',      // Emerald Shield
  gatewayQueue: '#2dd4bf',    // Liquid Teal
  autoscaler: '#fb923c',      // Warm Amber-Orange (KEDA)
  hpaCyan: '#38bdf8',         // Sky Cyan
  workerPods: '#34d399',      // Crisp Emerald
  pausePod: '#f59e0b',        // Warm Gold Standby Buffer
  llmEngine: '#60a5fa',       // Ice-Cobalt GPU Core

  // Status semantics
  pending: '#f59e0b',
  creating: '#38bdf8',
  running: '#34d399',
  terminating: '#f87171',
  danger: '#ef4444',
} as const;

export function hex(h: string): Color3 {
  return Color3.FromHexString(h);
}

export class StudioMaterialFactory {
  private cache = new Map<string, PBRMaterial | StandardMaterial>();

  constructor(private readonly scene: Scene) {}

  /**
   * Smoked dark obsidian core slab inside each liquid-glass node.
   */
  public smokedCore(name: string, tintHex: string = STUDIO_COLORS.obsidianCore): PBRMaterial {
    const key = `core:${name}:${tintHex}`;
    const existing = this.cache.get(key);
    if (existing) return existing as PBRMaterial;

    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = Color3.Lerp(hex('#080a0f'), hex(tintHex), 0.06);
    mat.metallic = 0.28;
    mat.roughness = 0.26;
    mat.clearCoat.isEnabled = true;
    mat.clearCoat.intensity = 0.65;
    mat.clearCoat.roughness = 0.14;
    this.cache.set(key, mat);
    return mat;
  }

  /**
   * Signature Liquid Glass shell: translucent smoked glass with glossy clearcoat
   * and subtle iridescent chromatic rim sheen (warm amber <-> ice-blue).
   */
  public liquidGlass(name: string, tintHex: string = '#94a3b8', alpha = 0.42, unique = false): PBRMaterial {
    const key = unique ? `lglass:${name}:${Math.random()}` : `lglass:${name}:${tintHex}:${alpha}`;
    if (!unique) {
      const existing = this.cache.get(key);
      if (existing) return existing as PBRMaterial;
    }

    const tint = hex(tintHex);
    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = Color3.Lerp(hex('#131926'), tint, 0.24);
    mat.emissiveColor = tint.scale(0.06);
    mat.metallic = 0.12;
    mat.roughness = 0.08;
    mat.alpha = alpha;
    mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    mat.backFaceCulling = true;
    mat.needDepthPrePass = true;

    mat.clearCoat.isEnabled = true;
    mat.clearCoat.intensity = 1.0;
    mat.clearCoat.roughness = 0.05;
    mat.clearCoat.indexOfRefraction = 1.52;

    mat.iridescence.isEnabled = true;
    mat.iridescence.intensity = 0.82;
    mat.iridescence.indexOfRefraction = 1.32;
    mat.iridescence.minimumThickness = 180;
    mat.iridescence.maximumThickness = 460;

    if (!unique) this.cache.set(key, mat);
    return mat;
  }

  /**
   * Brushed metallic-glass bezel ring that catches the warm-amber & ice-blue rim lights.
   */
  public glassBezel(name: string, tintHex: string = STUDIO_COLORS.silverRim): PBRMaterial {
    const key = `bezel:${name}:${tintHex}`;
    const existing = this.cache.get(key);
    if (existing) return existing as PBRMaterial;

    const tint = hex(tintHex);
    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = Color3.Lerp(hex('#cbd5e1'), tint, 0.32);
    mat.emissiveColor = tint.scale(0.14);
    mat.metallic = 0.88;
    mat.roughness = 0.14;
    mat.clearCoat.isEnabled = true;
    mat.clearCoat.intensity = 0.9;
    mat.clearCoat.roughness = 0.06;
    mat.iridescence.isEnabled = true;
    mat.iridescence.intensity = 0.65;
    mat.iridescence.minimumThickness = 200;
    mat.iridescence.maximumThickness = 420;
    this.cache.set(key, mat);
    return mat;
  }

  /**
   * Luminous glass-encased signal/accent element (pod chip, queue token, tensor lane).
   */
  public accent(name: string, colorHex: string, emissiveStrength = 0.35, unique = false): PBRMaterial {
    const key = unique ? `accent:${name}:${Math.random()}` : `accent:${name}:${colorHex}:${emissiveStrength}`;
    if (!unique) {
      const existing = this.cache.get(key);
      if (existing) return existing as PBRMaterial;
    }

    const c = hex(colorHex);
    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = Color3.Lerp(hex('#1e293b'), c, 0.78);
    mat.emissiveColor = c.scale(Math.min(0.85, Math.max(0.18, emissiveStrength)));
    mat.metallic = 0.22;
    mat.roughness = 0.16;
    mat.clearCoat.isEnabled = true;
    mat.clearCoat.intensity = 0.95;
    mat.clearCoat.roughness = 0.08;
    if (!unique) this.cache.set(key, mat);
    return mat;
  }

  public cutawayShell(name: string, tintHex: string, initialAlpha = 0.36): PBRMaterial {
    return this.liquidGlass(`shell_${name}`, tintHex, initialAlpha, true);
  }

  public glass(name: string, tintHex: string = '#60a5fa', alpha = 0.34): PBRMaterial {
    return this.liquidGlass(name, tintHex, alpha, true);
  }

  public metal(name: string, colorHex: string = '#334155', roughness = 0.24): PBRMaterial {
    const key = `metal:${name}:${colorHex}:${roughness}`;
    const existing = this.cache.get(key);
    if (existing) return existing as PBRMaterial;

    const mat = new PBRMaterial(key, this.scene);
    mat.albedoColor = hex(colorHex);
    mat.metallic = 0.72;
    mat.roughness = roughness;
    mat.clearCoat.isEnabled = true;
    mat.clearCoat.intensity = 0.5;
    this.cache.set(key, mat);
    return mat;
  }

  public led(name: string, colorHex: string, intensity = 0.65): StandardMaterial {
    const mat = new StandardMaterial(`led:${name}`, this.scene);
    const c = hex(colorHex);
    mat.diffuseColor = c;
    mat.emissiveColor = c.scale(Math.min(1.0, intensity));
    mat.specularColor = Color3.White();
    return mat;
  }
}
