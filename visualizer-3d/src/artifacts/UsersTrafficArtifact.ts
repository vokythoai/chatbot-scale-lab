import { Mesh, MeshBuilder, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class UsersTrafficArtifact extends BaseArtifact {
  private readonly userColumns: Mesh[] = [];
  private readonly shieldMesh: Mesh;
  private readonly shieldFrame: Mesh;
  private readonly tagTraffic: DiegeticTag;
  private readonly tagShield: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'users-edge',
      indexLabel: '01',
      title: 'Users & Edge Shield',
      accentHex: STUDIO_COLORS.usersEdge,
      position: new Vector3(-11.2, 0, -2.0),
      focusOffset: new Vector3(0, 1.4, 0),
      badgeHeight: 4.5,
    });

    this.buildPlinth(4.8, 4.4, STUDIO_COLORS.usersEdge);

    // 6 kinetic concurrent-user traffic bars
    for (let i = 0; i < 6; i++) {
      const col = i % 3;
      const row = Math.floor(i / 3);
      const bar = MeshBuilder.CreateBox(`userBar_${i}`, { width: 0.72, height: 1, depth: 0.72 }, scene);
      bar.parent = this.root;
      bar.position.set(-1.1 + col * 0.95, 0.85, -0.65 + row * 1.15);
      bar.material = mats.accent(`userBarMat_${i}`, STUDIO_COLORS.usersEdge, 0.1);
      this.registerShadow(bar);
      this.registerPickable(bar);
      this.userColumns.push(bar);
    }

    // Stage 05 Edge Guardrail & Semantic Cache Shield (slides up when Stage 5 is active!)
    this.shieldMesh = MeshBuilder.CreateBox('guardrailShield', { width: 0.16, height: 2.7, depth: 3.6 }, scene);
    this.shieldMesh.parent = this.root;
    this.shieldMesh.position.set(2.05, 1.65, 0);
    this.shieldMesh.material = mats.glass('guardrailGlass', STUDIO_COLORS.guardrails, 0.42);
    this.registerPickable(this.shieldMesh);

    this.shieldFrame = MeshBuilder.CreateBox('guardrailFrame', { width: 0.24, height: 0.16, depth: 3.72 }, scene);
    this.shieldFrame.parent = this.root;
    this.shieldFrame.position.set(2.05, 3.05, 0);
    this.shieldFrame.material = mats.accent('guardrailCap', STUDIO_COLORS.guardrails, 0.16);

    this.tagTraffic = this.createTag('users', new Vector3(-0.3, 3.15, 0), 2.3);
    this.tagShield = this.createTag('shield', new Vector3(2.05, 3.55, 0), 2.5);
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
    const intensity = Math.min(1, snap.concurrentUsers / 220);
    for (let i = 0; i < this.userColumns.length; i++) {
      const wave = 0.22 + intensity * (1.85 + 0.35 * Math.sin(snap.simTime * 3.4 + i * 0.9));
      const bar = this.userColumns[i];
      bar.scaling.y += (wave - bar.scaling.y) * Math.min(1, dt * 7);
      bar.position.y = 0.36 + bar.scaling.y * 0.5;
    }

    // Smooth raise/lower of Stage 5 Guardrail Shield
    const targetY = snap.guardrailsActive ? 1.65 : -1.5;
    this.shieldMesh.position.y += (targetY - this.shieldMesh.position.y) * Math.min(1, dt * 7);
    this.shieldMesh.setEnabled(this.shieldMesh.position.y > -0.8);
    this.shieldFrame.position.y = this.shieldMesh.position.y + 1.4;
    this.shieldFrame.setEnabled(this.shieldMesh.isEnabled());
  }
}
