import { Mesh, MeshBuilder, Scene, ShadowGenerator, TransformNode, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class AutoscalerBrainArtifact extends BaseArtifact {
  private readonly radarArm: TransformNode;
  private readonly cpuBar: Mesh;
  private readonly thresholdLine: Mesh;
  private readonly cooldownSegments: Mesh[] = [];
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
      focusOffset: new Vector3(0, 1.5, 0),
      badgeHeight: 4.7,
    });

    this.buildPlinth(5.2, 4.4, STUDIO_COLORS.autoscaler);

    // Cutaway architectural housing
    const shellMat = mats.cutawayShell('scalerShell', STUDIO_COLORS.autoscaler, 0.84);
    this.registerShell(shellMat);
    const housing = MeshBuilder.CreateBox('scalerHousing', { width: 4.5, height: 2.3, depth: 3.6 }, scene);
    housing.parent = this.root;
    housing.position.set(0, 1.51, 0);
    housing.material = shellMat;
    this.registerPickable(housing);

    // Rotating KEDA polling radar sweep
    this.radarArm = new TransformNode('kedaRadarArm', scene);
    this.radarArm.parent = this.root;
    this.radarArm.position.set(-1.1, 0.72, 0);

    const dish = MeshBuilder.CreateCylinder('radarBase', { diameter: 1.6, height: 0.16, tessellation: 24 }, scene);
    dish.parent = this.radarArm;
    dish.material = mats.metal('radarMetal', STUDIO_COLORS.aluminum);

    const needle = MeshBuilder.CreateBox('radarNeedle', { width: 0.78, height: 0.12, depth: 0.12 }, scene);
    needle.parent = this.radarArm;
    needle.position.set(0.36, 0.14, 0);
    needle.material = mats.accent('radarNeedleMat', STUDIO_COLORS.autoscaler, 0.25);

    // CPU Meter (proves Stage 1 CPU HPA stays far below 50% threshold!)
    this.cpuBar = MeshBuilder.CreateBox('cpuMeterBar', { width: 0.55, height: 1.8, depth: 0.55 }, scene);
    this.cpuBar.parent = this.root;
    this.cpuBar.position.set(1.25, 1.26, 0.7);
    this.cpuBar.material = mats.accent('cpuBarMat', STUDIO_COLORS.hpaCyan, 0.12);

    this.thresholdLine = MeshBuilder.CreateBox('cpuThreshLine', { width: 0.95, height: 0.08, depth: 0.95 }, scene);
    this.thresholdLine.parent = this.root;
    this.thresholdLine.position.set(1.25, 1.36, 0.7); // 50% mark
    this.thresholdLine.material = mats.accent('cpuThreshMat', STUDIO_COLORS.danger, 0.22);

    // 12-segment radial cooldownPeriod ring (Stage 2-5)
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const seg = MeshBuilder.CreateBox(`cdSeg_${i}`, { width: 0.16, height: 0.14, depth: 0.24 }, scene);
      seg.parent = this.root;
      seg.position.set(1.15 + Math.cos(ang) * 0.72, 0.56, -0.75 + Math.sin(ang) * 0.72);
      seg.rotation.y = -ang;
      seg.material = mats.accent(`cdSegMat_${i}`, STUDIO_COLORS.hpaCyan, 0.16);
      this.cooldownSegments.push(seg);
    }

    // Stage 4/5 Cron Pre-warming halo ring
    this.cronRing = MeshBuilder.CreateTorus('cronPrewarmRing', { diameter: 2.15, thickness: 0.11, tessellation: 28 }, scene);
    this.cronRing.parent = this.root;
    this.cronRing.position.set(-1.1, 2.05, 0);
    this.cronRing.material = mats.accent('cronRingMat', STUDIO_COLORS.gatewayQueue, 0.2);

    this.tagStatus = this.createTag('scalerStatus', new Vector3(-0.9, 3.15, 0), 2.5);
    this.tagFormula = this.createTag('scalerFormula', new Vector3(1.2, 2.75, 0.6), 2.3);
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
      this.setTag(this.tagStatus, `${snap.scalerStatus} → ${snap.desiredPods}`, statusColor, snap.scalerStatus === 'SCALING_UP' || snap.scalerStatus === 'ACTIVATING');
      const extra = snap.cronPrewarmActive ? 'CRON PRE-WARM ON' : `POLL ${(snap.pollProgress * 100).toFixed(0)}%`;
      this.setTag(this.tagFormula, extra, snap.cronPrewarmActive ? STUDIO_COLORS.gatewayQueue : STUDIO_COLORS.hpaCyan, false);
    }
  }

  protected onUpdate(dt: number, snap: ChatbotSimSnapshot): void {
    // Rotate KEDA radar in Stage 2-5, freeze in Stage 1
    if (snap.stage >= 2) {
      this.radarArm.rotation.y += dt * 2.4;
    }

    // CPU meter height
    const cpuFrac = Math.max(0.08, Math.min(1, snap.cpuUtilPerc / 100));
    this.cpuBar.scaling.y += (cpuFrac - this.cpuBar.scaling.y) * Math.min(1, dt * 6);
    this.cpuBar.position.y = 0.36 + (1.8 * this.cpuBar.scaling.y) * 0.5;
    this.thresholdLine.setEnabled(snap.stage === 1);

    // Cooldown radial segments
    const litSegments = snap.stage >= 2 ? Math.ceil(snap.cooldownProgress * 12) : 0;
    for (let i = 0; i < this.cooldownSegments.length; i++) {
      this.cooldownSegments[i].setEnabled(i < litSegments);
    }

    // Cron pre-warm ring
    this.cronRing.setEnabled(snap.cronPrewarmActive);
    if (snap.cronPrewarmActive) {
      this.cronRing.rotation.y += dt * 0.9;
    }
  }
}
