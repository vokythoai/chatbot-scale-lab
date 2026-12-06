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
  drawLiquidIconDisc,
  drawMacroNameplate,
  roundRect,
  type ArchIconType,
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
      worldWidth: 4.3,
      worldHeight: 0.94,
      texWidth: 660,
      texHeight: 148,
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

  /**
   * Builds a sleek, low-profile rounded-stadium (pill) Liquid Glass software component casing:
   * - Smooth closed chromatic glass bezel rim tube (warm amber <-> ice-blue specular sheen)
   * - Recessed smoked obsidian interior tray
   * - Translucent clearcoat glass cover
   * - Optional circular glowing liquid-glass emblem medallion (like the reference pill orb)
   */
  protected buildLiquidPillNode(
    width: number,
    depth: number,
    accentHex: string,
    icon?: { type: ArchIconType; offsetX: number; offsetZ?: number; diameter?: number },
  ): Mesh {
    const cornerR = Math.min(depth * 0.48, width * 0.36);
    const straightHalfX = Math.max(0.01, width / 2 - cornerR);
    const straightHalfZ = Math.max(0.01, depth / 2 - cornerR);

    // 1) Continuous closed rounded-rect / pill perimeter curve for the curved liquid-glass bezel
    const rimPts: Vector3[] = [];
    const segsPerCorner = 12;
    const corners: Array<{ cx: number; cz: number; startA: number }> = [
      { cx: straightHalfX, cz: straightHalfZ, startA: 0 },
      { cx: -straightHalfX, cz: straightHalfZ, startA: Math.PI * 0.5 },
      { cx: -straightHalfX, cz: -straightHalfZ, startA: Math.PI },
      { cx: straightHalfX, cz: -straightHalfZ, startA: Math.PI * 1.5 },
    ];
    for (const c of corners) {
      for (let i = 0; i <= segsPerCorner; i++) {
        const a = c.startA + (i / segsPerCorner) * (Math.PI * 0.5);
        rimPts.push(new Vector3(c.cx + Math.cos(a) * cornerR, 0.24, c.cz + Math.sin(a) * cornerR));
      }
    }
    rimPts.push(rimPts[0].clone());

    const outerBezel = MeshBuilder.CreateTube(
      `${this.id}_liquidBezel`,
      { path: rimPts, radius: 0.22, tessellation: 18, updatable: false },
      this.scene,
    );
    outerBezel.parent = this.root;
    outerBezel.material = this.mats.glassBezel(`${this.id}_bezelMat`, accentHex);
    this.registerShadow(outerBezel);
    this.registerPickable(outerBezel);

    // Subtle accent underglow ring hugging the floor
    const glowPts = rimPts.map((p) => new Vector3(p.x * 0.99, 0.04, p.z * 0.99));
    const underGlow = MeshBuilder.CreateTube(
      `${this.id}_underGlow`,
      { path: glowPts, radius: 0.045, tessellation: 10 },
      this.scene,
    );
    underGlow.parent = this.root;
    underGlow.material = this.mats.accent(`${this.id}_glowMat`, accentHex, 0.55);
    underGlow.isPickable = false;

    // 2) Recessed smoked obsidian floor tray filling the stadium shape seamlessly
    const trayMat = this.mats.smokedCore(`${this.id}_coreMat`, accentHex);
    const centerTray = MeshBuilder.CreateBox(
      `${this.id}_coreCenter`,
      { width: Math.max(0.1, width - cornerR * 2 + 0.06), height: 0.24, depth: depth - 0.06 },
      this.scene,
    );
    centerTray.parent = this.root;
    centerTray.position.y = 0.2;
    centerTray.material = trayMat;
    this.registerPickable(centerTray);

    if (depth - cornerR * 2 > 0.08) {
      const sideTray = MeshBuilder.CreateBox(
        `${this.id}_coreSide`,
        { width: width - 0.06, height: 0.24, depth: depth - cornerR * 2 + 0.06 },
        this.scene,
      );
      sideTray.parent = this.root;
      sideTray.position.y = 0.2;
      sideTray.material = trayMat;
      this.registerPickable(sideTray);
    }

    for (let idx = 0; idx < corners.length; idx++) {
      const c = corners[idx];
      const cyl = MeshBuilder.CreateCylinder(
        `${this.id}_coreCorner_${idx}`,
        { diameter: cornerR * 2 - 0.04, height: 0.24, tessellation: 24 },
        this.scene,
      );
      cyl.parent = this.root;
      cyl.position.set(c.cx, 0.2, c.cz);
      cyl.material = trayMat;
      this.registerPickable(cyl);
    }

    // 3) Optional glowing circular liquid-glass icon orb (reference aesthetic!)
    if (icon) {
      const diam = icon.diameter ?? Math.min(2.2, depth * 0.68);
      const oz = icon.offsetZ ?? 0;

      // Smoked circular lens cushion
      const lens = MeshBuilder.CreateCylinder(
        `${this.id}_iconLens`,
        { diameter: diam, height: 0.2, tessellation: 36 },
        this.scene,
      );
      lens.parent = this.root;
      lens.position.set(icon.offsetX, 0.36, oz);
      lens.material = this.mats.liquidGlass(`${this.id}_lensMat`, accentHex, 0.56);
      this.registerPickable(lens);

      // Chrome-glass specular ring around the orb
      const orbRing = MeshBuilder.CreateTorus(
        `${this.id}_iconRing`,
        { diameter: diam, thickness: 0.095, tessellation: 40 },
        this.scene,
      );
      orbRing.parent = this.root;
      orbRing.position.set(icon.offsetX, 0.45, oz);
      orbRing.material = this.mats.glassBezel(`${this.id}_orbRingMat`, accentHex);
      orbRing.isPickable = false;

      // Crisp horizontal glowing vector icon on top of the lens
      const iconPanel = createStudioHudPanel(this.scene, `${this.id}_iconFace`, this.root, {
        worldWidth: diam * 0.96,
        worldHeight: diam * 0.96,
        texWidth: 256,
        texHeight: 256,
        position: new Vector3(icon.offsetX, 0.49, oz),
        rotation: new Vector3(Math.PI / 2, 0, 0),
        billboard: false,
      });
      iconPanel.draw((ctx, w, h) => drawLiquidIconDisc(ctx, w, h, icon.type, accentHex));
    }

    return outerBezel;
  }

  /**
   * Builds a circular liquid-glass dial node (ideal for the Autoscaler Brain).
   */
  protected buildLiquidDialNode(diameter: number, accentHex: string, icon?: ArchIconType): Mesh {
    const bezel = MeshBuilder.CreateTorus(
      `${this.id}_dialBezel`,
      { diameter, thickness: 0.38, tessellation: 52 },
      this.scene,
    );
    bezel.parent = this.root;
    bezel.position.y = 0.24;
    bezel.material = this.mats.glassBezel(`${this.id}_dialBezelMat`, accentHex);
    this.registerShadow(bezel);
    this.registerPickable(bezel);

    const underRing = MeshBuilder.CreateTorus(
      `${this.id}_dialGlow`,
      { diameter: diameter + 0.06, thickness: 0.08, tessellation: 48 },
      this.scene,
    );
    underRing.parent = this.root;
    underRing.position.y = 0.05;
    underRing.material = this.mats.accent(`${this.id}_dialGlowMat`, accentHex, 0.58);
    underRing.isPickable = false;

    const core = MeshBuilder.CreateCylinder(
      `${this.id}_dialCore`,
      { diameter: diameter - 0.14, height: 0.26, tessellation: 48 },
      this.scene,
    );
    core.parent = this.root;
    core.position.y = 0.21;
    core.material = this.mats.smokedCore(`${this.id}_dialCoreMat`, accentHex);
    this.registerPickable(core);

    if (icon) {
      const iconPanel = createStudioHudPanel(this.scene, `${this.id}_dialIcon`, this.root, {
        worldWidth: 1.65,
        worldHeight: 1.65,
        texWidth: 256,
        texHeight: 256,
        position: new Vector3(-0.95, 0.38, 0),
        rotation: new Vector3(Math.PI / 2, 0, 0),
        billboard: false,
      });
      iconPanel.draw((ctx, w, h) => drawLiquidIconDisc(ctx, w, h, icon, accentHex));
    }

    return bezel;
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
      roundRect(ctx, 4, 4, w - 8, h - 8, 22);
      if (solid) {
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, accentHex);
        g.addColorStop(1, 'rgba(15, 23, 42, 0.92)');
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = 'rgba(12, 16, 24, 0.86)';
      }
      ctx.fill();

      ctx.strokeStyle = solid ? 'rgba(255, 255, 255, 0.55)' : accentHex;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 24px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, h / 2 + 1);
    });
  }

  public update(dt: number, snap: ChatbotSimSnapshot, revealFactor: number): void {
    for (const mat of this.shellMaterials) {
      mat.alpha = 0.36 - revealFactor * 0.22;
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
