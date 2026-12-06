import { Mesh, MeshBuilder, Scene, ShadowGenerator, TransformNode, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class AutoscalerBrainArtifact extends BaseArtifact {
  private readonly radarArm: TransformNode;
  private readonly cpuBar: Mesh;
  private readonly thresholdLine: Mesh;
  private readonly cooldownPips: Mesh[] = [];
  private readonly cronRing: Mesh;
  private readonly tagStatus: DiegeticTag;
  private readonly tagFormula: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'autoscaler-brain',
      indexLabel: '03',
      title: 'Autoscaler Brain',
      accentHex: STUDIO_COLORS.autoscaler,
      position: new Vector3(4.6, 0, -4.8),
      focusOffset: new Vector3(0, 0.7, 0),
      badgeHeight: 2.85,
    });

    // Circular liquid-glass precision control dial (replaces tall housing box!)
    this.buildLiquidDialNode(4.4, STUDIO_COLORS.autoscaler, 'autoscaler');

    // Low translucent dome lens covering the dial
    const shellMat = mats.cutawayShell('scalerDome', STUDIO_COLORS.autoscaler, 0.24);
    this.registerShell(shellMat);
    const dome = MeshBuilder.CreateCylinder(
      'scalerGlassLens',
      { diameter: 4.1, height: 0.14, tessellation: 48 },
      scene,
    );
    dome.parent = this.root;
    dome.position.y = 0.42;
    dome.material = shellMat;
    this.registerPickable(dome);

    // Rotating luminous KEDA sweep needle around the icon orb
    this.radarArm = new TransformNode('kedaRadarArm', scene);
    this.radarArm.parent = this.root;
    this.radarArm.position.set(-0.95, 0.48, 0);

    const needle = MeshBuilder.CreateCapsule(
      'radarNeedle',
      { radius: 0.055, height: 0.92, tessellation: 12 },
      scene,
    );
    needle.parent = this.radarArm;
    needle.rotation.z = Math.PI / 2;
    needle.position.set(0.42, 0.05, 0);
    needle.material = mats.accent('radarNeedleMat', STUDIO_COLORS.autoscaler, 0.72);

    // Sleek horizontal CPU Meter capsule on the right half of the dial
    this.cpuBar = MeshBuilder.CreateCapsule(
      'cpuMeterBar',
      { radius: 0.11, height: 1.5, tessellation: 14 },
      scene,
    );
    this.cpuBar.parent = this.root;
    this.cpuBar.rotation.x = Math.PI / 2;
    this.cpuBar.position.set(1.05, 0.48, 0.2);
    this.cpuBar.material = mats.accent('cpuBarMat', STUDIO_COLORS.hpaCyan, 0.55);

    this.thresholdLine = MeshBuilder.CreateBox('cpuThreshLine', { width: 0.48, height: 0.08, depth: 0.08 }, scene);
    this.thresholdLine.parent = this.root;
    this.thresholdLine.position.set(1.05, 0.52, 0.2);
    this.thresholdLine.material = mats.accent('cpuThreshMat', STUDIO_COLORS.danger, 0.75);

    // 12 glowing cooldown LED pips orbiting the outer dial rim
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const pip = MeshBuilder.CreateSphere(`cdPip_${i}`, { diameter: 0.16, segments: 10 }, scene);
      pip.parent = this.root;
      pip.position.set(Math.cos(ang) * 1.88, 0.48, Math.sin(ang) * 1.88);
      pip.material = mats.accent(`cdPipMat_${i}`, STUDIO_COLORS.hpaCyan, 0.65);
      this.cooldownPips.push(pip);
    }

    // Hovering Stage 4/5 Cron Pre-warming liquid-glass halo
    this.cronRing = MeshBuilder.CreateTorus(
      'cronPrewarmRing',
      { diameter: 4.9, thickness: 0.075, tessellation: 48 },
      scene,
    );
    this.cronRing.parent = this.root;
    this.cronRing.position.set(0, 0.72, 0);
    this.cronRing.material = mats.accent('cronRingMat', STUDIO_COLORS.gatewayQueue, 0.68);

    this.tagStatus = this.createTag('scalerStatus', new Vector3(-0.75, 1.65, 0), 2.5);
    this.tagFormula = this.createTag('scalerFormula', new Vector3(1.15, 1.35, 0.6), 2.3);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    if (snap.stage === 1) {
      return {
        title: 'Naive CPU HPA',
        status: `CPU ${snap.cpuUtilPerc.toFixed(0)}% < 50% (BLIND!)`,
        accent: STUDIO_COLORS.danger,
      };
    }
    return {
      title: snap.scalerModeLabel,
      status: `${snap.scalerStatus} · Target=${snap.desiredPods} pods`,
      accent: STUDIO_COLORS.autoscaler,
    };
  }

  protected updateTags(snap: ChatbotSimSnapshot): void {
    if (snap.stage === 1) {
      this.setTag(this.tagStatus, 'HPA BLIND (CPU < 50%)', STUDIO_COLORS.danger, true);
      this.setTag(this.tagFormula, `CPU: ${snap.cpuUtilPerc.toFixed(0)}% / 50%`, STUDIO_COLORS.danger, false);
    } else {
      const statusColor = snap.scalerStatus === 'COOLDOWN_HOLD' ? STUDIO_COLORS.hpaCyan : STUDIO_COLORS.autoscaler;
      this.setTag(
        this.tagStatus,
        `${snap.scalerStatus} → ${snap.desiredPods}`,
        statusColor,
        snap.scalerStatus === 'SCALING_UP' || snap.scalerStatus === 'ACTIVATING',
      );
      const extra = snap.cronPrewarmActive ? 'CRON PRE-WARM ON' : `POLL ${(snap.pollProgress * 100).toFixed(0)}%`;
      this.setTag(this.tagFormula, extra, snap.cronPrewarmActive ? STUDIO_COLORS.gatewayQueue : STUDIO_COLORS.hpaCyan, false);
    }
  }

  protected onUpdate(dt: number, snap: ChatbotSimSnapshot): void {
    if (snap.stage >= 2) {
      this.radarArm.rotation.y += dt * 2.4;
    }

    const cpuFrac = Math.max(0.14, Math.min(1, snap.cpuUtilPerc / 100));
    this.cpuBar.scaling.y += (cpuFrac - this.cpuBar.scaling.y) * Math.min(1, dt * 6);
    this.thresholdLine.setEnabled(snap.stage === 1);

    const litSegments = snap.stage >= 2 ? Math.ceil(snap.cooldownProgress * 12) : 0;
    for (let i = 0; i < this.cooldownPips.length; i++) {
      this.cooldownPips[i].setEnabled(i < litSegments);
    }

    this.cronRing.setEnabled(snap.cronPrewarmActive);
    if (snap.cronPrewarmActive) {
      this.cronRing.rotation.y += dt * 0.9;
    }
  }
}
