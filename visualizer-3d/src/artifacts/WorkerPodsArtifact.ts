import { Mesh, MeshBuilder, PBRMaterial, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot, PodPhase } from '../engine/types';
import { STUDIO_COLORS, hex, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class WorkerPodsArtifact extends BaseArtifact {
  private readonly podMeshes: Mesh[] = [];
  private readonly podMats: PBRMaterial[] = [];
  private readonly pausePodMeshes: Mesh[] = [];
  private readonly tagPods: DiegeticTag;
  private readonly tagPause: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'worker-pods',
      indexLabel: '04',
      title: 'Pod & Node Bays',
      accentHex: STUDIO_COLORS.workerPods,
      position: new Vector3(-2.0, 0, 4.3),
      focusOffset: new Vector3(0, 1.2, 0),
      badgeHeight: 4.3,
    });

    this.buildPlinth(8.6, 4.6, STUDIO_COLORS.workerPods);

    // 10 Architectural Pod Bays (2 rows x 5 cols)
    for (let i = 0; i < 10; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const x = -3.2 + col * 1.3;
      const z = -1.0 + row * 1.9;

      const bay = MeshBuilder.CreateBox(`podBay_${i}`, { width: 1.05, height: 0.08, depth: 1.25 }, scene);
      bay.parent = this.root;
      bay.position.set(x, 0.4, z);
      bay.material = mats.metal(`podBayMat_${i}`, STUDIO_COLORS.aluminum, 0.55);

      const pod = MeshBuilder.CreateBox(`podCube_${i}`, { width: 0.88, height: 1.3, depth: 1.02 }, scene);
      pod.parent = this.root;
      pod.position.set(x, 1.08, z);
      const pMat = mats.accent(`podMat_${i}`, STUDIO_COLORS.running, 0.1, true);
      pod.material = pMat;
      pod.setEnabled(false);
      this.registerShadow(pod);
      this.registerPickable(pod);
      this.podMeshes.push(pod);
      this.podMats.push(pMat);
    }

    // 2 Dedicated Over-provisioning Pause Pod slots on the right edge (Stage 4 & 5!)
    for (let i = 0; i < 2; i++) {
      const z = -1.0 + i * 1.9;
      const pauseBox = MeshBuilder.CreateBox(`pausePod_${i}`, { width: 0.92, height: 1.2, depth: 1.04 }, scene);
      pauseBox.parent = this.root;
      pauseBox.position.set(3.45, 1.05, z);
      pauseBox.material = mats.glass(`pausePodMat_${i}`, STUDIO_COLORS.pausePod, 0.52);
      this.registerPickable(pauseBox);
      this.pausePodMeshes.push(pauseBox);
    }

    this.tagPods = this.createTag('podsCount', new Vector3(-0.6, 3.05, 0), 2.5);
    this.tagPause = this.createTag('pauseInfo', new Vector3(3.45, 2.95, 0), 2.5);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    const roleLabel = snap.stage <= 2 ? 'Chatbot API Pods' : snap.stage === 3 ? 'RAG Worker Pods' : 'Compute + Pause Pods';
    return {
      title: roleLabel,
      status: `${snap.runningPods}/${snap.desiredPods} Running · Pause:${snap.pausePodsSeated}`,
      accent: snap.runningPods === 0 ? STUDIO_COLORS.slateMuted : STUDIO_COLORS.workerPods,
    };
  }

  protected updateTags(snap: ChatbotSimSnapshot): void {
    this.setTag(
      this.tagPods,
      `PODS: ${snap.runningPods} RUN / ${snap.pendingPods} PEND`,
      snap.pendingPods > 0 ? STUDIO_COLORS.pending : STUDIO_COLORS.workerPods,
      snap.runningPods > 0,
    );
    if (snap.stage >= 4) {
      this.tagPause.panel.mesh.setEnabled(true);
      const txt =
        snap.pausePodsPreempted > 0
          ? `PAUSE EVICTED (${Math.round(snap.nodeWarmingProgress * 100)}%)`
          : `PAUSE PODS: ${snap.pausePodsSeated} WARM`;
      this.setTag(this.tagPause, txt, STUDIO_COLORS.pausePod, snap.pausePodsPreempted > 0);
    } else {
      this.tagPause.panel.mesh.setEnabled(false);
    }
  }

  private colorForPhase(phase: PodPhase): string {
    if (phase === 'Pending') return STUDIO_COLORS.pending;
    if (phase === 'ContainerCreating') return STUDIO_COLORS.creating;
    if (phase === 'Terminating') return STUDIO_COLORS.terminating;
    return STUDIO_COLORS.running;
  }

  protected onUpdate(dt: number, snap: ChatbotSimSnapshot): void {
    const bySlot = new Map<number, (typeof snap.pods)[number]>();
    for (const p of snap.pods) bySlot.set(p.slotIndex, p);

    for (let i = 0; i < this.podMeshes.length; i++) {
      const pod = bySlot.get(i);
      const mesh = this.podMeshes[i];
      if (!pod) {
        mesh.setEnabled(false);
        continue;
      }
      mesh.setEnabled(true);
      const c = hex(this.colorForPhase(pod.phase));
      this.podMats[i].albedoColor = c;
      this.podMats[i].emissiveColor = c.scale(0.12);

      const targetScaleY = pod.phase === 'Running' ? 1.0 : pod.phase === 'Terminating' ? 0.35 : 0.65;
      mesh.scaling.y += (targetScaleY - mesh.scaling.y) * Math.min(1, dt * 8);
      mesh.position.y = 0.44 + 0.65 * mesh.scaling.y;
    }

    // Pause Pods animation: seated gently vs lifted/evicted when preempted!
    const showPause = snap.stage >= 4;
    for (let i = 0; i < this.pausePodMeshes.length; i++) {
      const pm = this.pausePodMeshes[i];
      pm.setEnabled(showPause);
      if (!showPause) continue;
      const isPreempted = i >= snap.pausePodsSeated;
      const targetY = isPreempted ? 2.45 + Math.sin(snap.simTime * 5) * 0.12 : 1.04;
      pm.position.y += (targetY - pm.position.y) * Math.min(1, dt * 6);
    }
  }
}
