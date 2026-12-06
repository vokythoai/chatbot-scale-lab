import {
  AbstractMesh,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  ShadowGenerator,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import type { ChatbotSimSnapshot, ComponentId } from '../engine/types';
import {
  createStudioHudPanel,
  drawMacroNameplate,
  roundRect,
  type HudPanelHandle,
} from '../studio/HudTextureFactory';
import type { StudioMaterialFactory } from '../studio/palette';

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
  protected readonly macroBadge: HudPanelHandle;
  private lastBadgeKey = '';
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

    this.macroBadge = createStudioHudPanel(scene, `${meta.id}_macroBadge`, this.root, {
      worldWidth: 4.1,
      worldHeight: 0.92,
      texWidth: 640,
      texHeight: 146,
      position: new Vector3(0, meta.badgeHeight, 0),
      billboard: true,
    });
  }

  public getFocusPoint(): Vector3 {
    return this.root.position.add(this.meta.focusOffset);
  }

  public setSoloVisible(visible: boolean): void {
    this.root.setEnabled(visible);
  }

  protected buildPlinth(width: number, depth: number, accentHex: string): Mesh {
    const base = MeshBuilder.CreateBox(`${this.id}_plinth`, { width, height: 0.36, depth }, this.scene);
    base.parent = this.root;
    base.position.y = 0.18;
    base.material = this.mats.ceramic(`${this.id}_plinthMat`, '#e6ecf2');
    this.registerShadow(base);
    this.registerPickable(base);

    const trim = MeshBuilder.CreateBox(`${this.id}_trim`, { width: width + 0.08, height: 0.1, depth: depth + 0.08 }, this.scene);
    trim.parent = this.root;
    trim.position.y = 0.05;
    trim.material = this.mats.accent(`${this.id}_trimMat`, accentHex, 0.08);
    trim.isPickable = false;
    return base;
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
      worldHeight: 0.38,
      texWidth: Math.round(worldWidth * 185),
      texHeight: 68,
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
      roundRect(ctx, 4, 4, w - 8, h - 8, 16);
      ctx.fillStyle = solid ? accentHex : 'rgba(248, 250, 252, 0.94)';
      ctx.fill();
      ctx.strokeStyle = accentHex;
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = solid ? '#ffffff' : '#0f172a';
      ctx.font = '700 26px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, h / 2 + 1);
    });
  }

  public update(dt: number, snap: ChatbotSimSnapshot, revealFactor: number): void {
    // Smooth cutaway shell translucency as camera zooms in (Macro -> Meso -> Micro)
    for (const mat of this.shellMaterials) {
      mat.alpha = 0.88 - revealFactor * 0.66;
    }

    this.hudTimer += dt;
    if (this.hudTimer >= 0.14) {
      this.hudTimer = 0;
      const { title, status, accent } = this.getMacroInfo(snap);
      const badgeKey = `${title}|${status}|${accent}`;
      if (badgeKey !== this.lastBadgeKey) {
        this.lastBadgeKey = badgeKey;
        this.macroBadge.draw((ctx, w, h) => {
          drawMacroNameplate(ctx, w, h, this.meta.indexLabel, title, status, accent);
        });
      }
      this.updateTags(snap);
    }

    this.onUpdate(dt, snap, revealFactor);
  }

  protected abstract getMacroInfo(snap: ChatbotSimSnapshot): { title: string; status: string; accent: string };
  protected abstract updateTags(snap: ChatbotSimSnapshot): void;
  protected abstract onUpdate(dt: number, snap: ChatbotSimSnapshot, revealFactor: number): void;
}
