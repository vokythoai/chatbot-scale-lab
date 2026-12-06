import { Mesh, MeshBuilder, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class UsersTrafficArtifact extends BaseArtifact {
  private readonly signalBars: Mesh[] = [];
  private readonly shieldArc: Mesh;
  private readonly shieldRim: Mesh;
  private readonly tagTraffic: DiegeticTag;
  private readonly tagShield: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'users-edge',
      indexLabel: '01',
      title: 'Users & Edge Shield',
      accentHex: STUDIO_COLORS.usersEdge,
      position: new Vector3(-11.2, 0, -2.0),
      focusOffset: new Vector3(0, 0.7, 0),
      badgeHeight: 2.75,
    });

    this.buildLiquidPillNode(5.2, 3.4, STUDIO_COLORS.usersEdge, {
      id: 'users',
      offsetX: -1.1,
      diameter: 2.35,
    });

    // 5 slim horizontal glowing signal level pills on the right half (low-profile software meter!)
    for (let i = 0; i < 5; i++) {
      const z = -0.88 + i * 0.44;
      const pill = MeshBuilder.CreateCapsule(
        `userSignal_${i}`,
        { radius: 0.09, height: 1.6, tessellation: 14 },
        scene,
      );
      pill.parent = this.root;
      pill.rotation.z = Math.PI / 2;
      pill.position.set(1.15, 0.44, z);
      pill.material = mats.accent(`userSignalMat_${i}`, STUDIO_COLORS.usersEdge, 0.45);
      this.registerPickable(pill);
      this.signalBars.push(pill);
    }

    // Stage 05 Edge Guardrail & Semantic Cache Curved Liquid-Glass Arc Shield
    const arcPts: Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = -0.85 + (i / 16) * 1.7;
      arcPts.push(new Vector3(2.85 + Math.cos(a) * 0.45, 0.95, Math.sin(a) * 1.65));
    }
    this.shieldArc = MeshBuilder.CreateTube(
      'guardrailShieldArc',
      { path: arcPts, radius: 0.14, tessellation: 14, cap: Mesh.CAP_ALL },
      scene,
    );
    this.shieldArc.parent = this.root;
    this.shieldArc.material = mats.liquidGlass('guardrailGlass', STUDIO_COLORS.guardrails, 0.56);
    this.registerPickable(this.shieldArc);

    const rimPts = arcPts.map((p) => new Vector3(p.x + 0.06, p.y + 0.18, p.z));
    this.shieldRim = MeshBuilder.CreateTube(
      'guardrailShieldRim',
      { path: rimPts, radius: 0.045, tessellation: 10 },
      scene,
    );
    this.shieldRim.parent = this.root;
    this.shieldRim.material = mats.accent('guardrailRim', STUDIO_COLORS.guardrails, 0.72);
    this.shieldRim.isPickable = false;

    this.tagTraffic = this.createTag('users', new Vector3(0.95, 1.42, 0), 2.15);
    this.tagShield = this.createTag('shield', new Vector3(2.85, 1.85, 0), 2.45);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    if (snap.guardrailsActive) {
      const hitPct = Math.round(snap.semanticCacheHitRate * 100);
      return {
        title: 'Users + Guardrails',
        status: `${snap.concurrentUsers} usr · ${hitPct}% CacheHit`,
        accent: STUDIO_COLORS.guardrails,
      };
    }
    return {
      title: 'Concurrent Users',
      status: `${snap.concurrentUsers} users · ${snap.waveLabel}`,
      accent: snap.timeoutRatePerc > 20 ? STUDIO_COLORS.danger : STUDIO_COLORS.usersEdge,
    };
  }

  protected updateTags(snap: ChatbotSimSnapshot): void {
    this.setTag(
      this.tagTraffic,
      `${snap.concurrentUsers} LIVE USERS`,
      snap.timeoutRatePerc > 20 ? STUDIO_COLORS.danger : STUDIO_COLORS.usersEdge,
      snap.timeoutRatePerc > 20,
    );
    if (snap.guardrailsActive) {
      this.tagShield.panel.mesh.setEnabled(true);
      this.setTag(
        this.tagShield,
        `SHIELD: ${Math.round(snap.semanticCacheHitRate * 100)}% CACHE`,
        STUDIO_COLORS.guardrails,
        true,
      );
    } else {
      this.tagShield.panel.mesh.setEnabled(false);
    }
  }

  protected onUpdate(dt: number, snap: ChatbotSimSnapshot): void {
    this.setNodeIcon(
      snap.guardrailsActive ? 'shield-check' : 'users',
      snap.guardrailsActive ? STUDIO_COLORS.guardrails : STUDIO_COLORS.usersEdge,
    );
    const intensity = Math.min(1, snap.concurrentUsers / 220);
    for (let i = 0; i < this.signalBars.length; i++) {
      const wave = 0.28 + intensity * (0.78 + 0.22 * Math.sin(snap.simTime * 3.6 + i * 0.95));
      const bar = this.signalBars[i];
      bar.scaling.y += (wave - bar.scaling.y) * Math.min(1, dt * 8);
    }

    const targetY = snap.guardrailsActive ? 0 : -1.2;
    this.shieldArc.position.y += (targetY - this.shieldArc.position.y) * Math.min(1, dt * 7);
    this.shieldArc.setEnabled(this.shieldArc.position.y > -0.7);
    this.shieldRim.position.y = this.shieldArc.position.y;
    this.shieldRim.setEnabled(this.shieldArc.isEnabled());
  }
}
