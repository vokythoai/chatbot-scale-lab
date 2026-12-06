import {
  AbstractMesh,
  Mesh,
  PBRMaterial,
  Scene,
  ShadowGenerator,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import type { ChatbotSimSnapshot, ComponentId } from '../engine/types';
import {
  createStudioHudPanel,
  renderOfficialLogoOnPanel,
  roundRect,
  type HudPanelHandle,
  type OfficialIconId,
} from '../studio/HudTextureFactory';
import { createLiquidGlassMaterial, createLiquidPillMesh } from '../studio/LiquidGlass';
import type { StudioMaterialFactory } from '../studio/palette';

export interface ArtifactLabelInfo {
  id: ComponentId;
  indexLabel: string;
  title: string;
  status: string;
  accent: string;
  anchorWorld: Vector3;
  visible: boolean;
}

export interface ArtifactMeta {
  id: ComponentId;
  indexLabel: string;
  title: string;
  accentHex: string;
  position: Vector3;
  focusOffset: Vector3;
  badgeHeight: number;
}

export interface DiegeticTag {
  panel: HudPanelHandle;
  lastKey: string;
}

export abstract class BaseArtifact {
  public readonly id: ComponentId;
  public readonly meta: ArtifactMeta;
  public readonly root: TransformNode;

  protected readonly shellMaterials: PBRMaterial[] = [];
  protected readonly diegeticTags: DiegeticTag[] = [];
  private iconPanel: HudPanelHandle | null = null;
  private lastIconKey = '';
  private lastMacroInfo = { title: '', status: '', accent: '#94a3b8' };
  private hudTimer = 0;

  constructor(
    protected readonly scene: Scene,
    protected readonly mats: StudioMaterialFactory,
    protected readonly shadowGen: ShadowGenerator,
    meta: ArtifactMeta,
  ) {
    this.id = meta.id;
    this.meta = meta;
    this.root = new TransformNode(`artifact_${meta.id}`, scene);
    this.root.position.copyFrom(meta.position);
    this.lastMacroInfo = { title: meta.title, status: '', accent: meta.accentHex };
  }

  public getLabelInfo(): ArtifactLabelInfo {
    return {
      id: this.id,
      indexLabel: this.meta.indexLabel,
      title: this.lastMacroInfo.title,
      status: this.lastMacroInfo.status,
      accent: this.lastMacroInfo.accent,
      anchorWorld: this.root.position.add(new Vector3(0, this.meta.badgeHeight * 0.72, 0)),
      visible: this.root.isEnabled(),
    };
  }

  public getFocusPoint(): Vector3 {
    return this.root.position.add(this.meta.focusOffset);
  }

  public setSoloVisible(visible: boolean): void {
    this.root.setEnabled(visible);
  }

  /**
   * Builds a true translucent Liquid Glass pill/stadium software component lens:
   * - Single seamless bevelled 3D rounded glass cushion (zero box edges or opaque slab!)
   * - Custom GLSL Fresnel + warm-amber / ice-blue chromatic dispersion glass shader
   * - Transparent smoked center so the dark dot-matrix floor visibly shines through
   * - Nested circular Liquid Glass orb housing a glowing vector icon emblem
   */
  protected buildLiquidPillNode(
    width: number,
    depth: number,
    accentHex: string,
    icon?: { id: OfficialIconId; offsetX: number; offsetZ?: number; diameter?: number },
  ): Mesh {
    const pillGlass = createLiquidPillMesh(this.scene, `${this.id}_liquidGlassPill`, width, depth, 0.36);
    pillGlass.parent = this.root;
    pillGlass.material = createLiquidGlassMaterial(this.scene, `${this.id}_pill`, accentHex, {
      baseAlpha: 0.14,
      rimStrength: 1.45,
    });
    this.registerPickable(pillGlass);

    if (icon) {
      const diam = icon.diameter ?? Math.min(2.35, depth * 0.7);
      const oz = icon.offsetZ ?? 0;

      const orbGlass = createLiquidPillMesh(this.scene, `${this.id}_liquidOrb`, diam, diam, 0.28);
      orbGlass.parent = this.root;
      orbGlass.position.set(icon.offsetX, 0.16, oz);
      orbGlass.material = createLiquidGlassMaterial(this.scene, `${this.id}_orb`, accentHex, {
        baseAlpha: 0.22,
        rimStrength: 1.6,
      });
      this.registerPickable(orbGlass);

      this.iconPanel = createStudioHudPanel(this.scene, `${this.id}_iconFace`, this.root, {
        worldWidth: diam * 0.88,
        worldHeight: diam * 0.88,
        texWidth: 256,
        texHeight: 256,
        position: new Vector3(icon.offsetX, 0.49, oz),
        rotation: new Vector3(Math.PI / 2, Math.PI * 0.84, 0),
        billboard: false,
      });
      this.setNodeIcon(icon.id, accentHex);
    }

    return pillGlass;
  }

  /**
   * Builds a circular Liquid Glass dial lens (for the Autoscaler Brain).
   */
  protected buildLiquidDialNode(diameter: number, accentHex: string, icon?: OfficialIconId): Mesh {
    const dialGlass = createLiquidPillMesh(this.scene, `${this.id}_liquidDial`, diameter, diameter, 0.36);
    dialGlass.parent = this.root;
    dialGlass.material = createLiquidGlassMaterial(this.scene, `${this.id}_dial`, accentHex, {
      baseAlpha: 0.14,
      rimStrength: 1.48,
    });
    this.registerPickable(dialGlass);

    if (icon) {
      const orbGlass = createLiquidPillMesh(this.scene, `${this.id}_dialOrb`, 1.85, 1.85, 0.28);
      orbGlass.parent = this.root;
      orbGlass.position.set(-0.95, 0.16, 0);
      orbGlass.material = createLiquidGlassMaterial(this.scene, `${this.id}_dialOrbMat`, accentHex, {
        baseAlpha: 0.22,
        rimStrength: 1.6,
      });
      this.registerPickable(orbGlass);

      this.iconPanel = createStudioHudPanel(this.scene, `${this.id}_dialIcon`, this.root, {
        worldWidth: 1.55,
        worldHeight: 1.55,
        texWidth: 256,
        texHeight: 256,
        position: new Vector3(-0.95, 0.49, 0),
        rotation: new Vector3(Math.PI / 2, Math.PI * 0.84, 0),
        billboard: false,
      });
      this.setNodeIcon(icon, accentHex);
    }

    return dialGlass;
  }

  protected setNodeIcon(iconId: OfficialIconId, accentHex: string): void {
    if (!this.iconPanel) return;
    const key = `${iconId}|${accentHex}`;
    if (this.lastIconKey === key) return;
    this.lastIconKey = key;
    renderOfficialLogoOnPanel(this.iconPanel, iconId, accentHex);
  }

  protected registerPickable(mesh: AbstractMesh): void {
    mesh.isPickable = true;
    mesh.metadata = { componentId: this.id };
  }

  protected registerShadow(mesh: AbstractMesh): void {
    this.shadowGen.addShadowCaster(mesh, false);
    mesh.receiveShadows = true;
  }

  protected registerShell(mat: PBRMaterial): void {
    this.shellMaterials.push(mat);
  }

  protected createTag(name: string, pos: Vector3, worldWidth = 2.0): DiegeticTag {
    const panel = createStudioHudPanel(this.scene, `${this.id}_tag_${name}`, this.root, {
      worldWidth,
      worldHeight: 0.36,
      texWidth: Math.round(worldWidth * 185),
      texHeight: 66,
      position: pos,
      billboard: true,
    });
    panel.mesh.renderingGroupId = 1;
    const tag: DiegeticTag = { panel, lastKey: '' };
    this.diegeticTags.push(tag);
    return tag;
  }

  protected setTag(tag: DiegeticTag, text: string, accentHex: string, solid = false): void {
    const key = `${text}|${accentHex}|${solid ? '1' : '0'}`;
    if (tag.lastKey === key) return;
    tag.lastKey = key;

    tag.panel.draw((ctx, w, h) => {
      // Per style.md §5: monochrome hairline dark-glass detail tag — zero neon gradient fills
      roundRect(ctx, 4, 4, w - 8, h - 8, 12);
      ctx.fillStyle = 'rgba(9, 11, 16, 0.86)';
      ctx.fill();

      ctx.strokeStyle = solid ? accentHex : 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 6px semantic status dot on the left instead of a neon filled pill
      ctx.beginPath();
      ctx.arc(24, h / 2, 6, 0, Math.PI * 2);
      ctx.fillStyle = accentHex;
      ctx.fill();

      ctx.fillStyle = '#f3f5f8';
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 40, h / 2 + 1);
    });
  }

  public update(dt: number, snap: ChatbotSimSnapshot, revealFactor: number): void {
    for (const mat of this.shellMaterials) {
      mat.alpha = 0.28 - revealFactor * 0.16;
    }

    // Per style.md §5.2: hide noisy secondary detail tags in MACRO overview; reveal cleanly on MESO/MICRO zoom
    const showDetails = revealFactor > 0.28;
    for (const tag of this.diegeticTags) {
      if (!showDetails) {
        tag.panel.mesh.setEnabled(false);
      } else {
        tag.panel.mesh.setEnabled(true);
      }
    }

    this.hudTimer += dt;
    if (this.hudTimer >= 0.14) {
      this.hudTimer = 0;
      this.lastMacroInfo = this.getMacroInfo(snap);
      if (showDetails) {
        this.updateTags(snap);
      }
    }

    this.onUpdate(dt, snap, revealFactor);
  }

  protected abstract getMacroInfo(snap: ChatbotSimSnapshot): { title: string; status: string; accent: string };
  protected abstract updateTags(snap: ChatbotSimSnapshot): void;
  protected abstract onUpdate(dt: number, snap: ChatbotSimSnapshot, revealFactor: number): void;
}
