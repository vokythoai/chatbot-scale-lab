import { Mesh, MeshBuilder, PBRMaterial, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot, PodPhase } from '../engine/types';
import { STUDIO_COLORS, hex, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class WorkerPodsArtifact extends BaseArtifact {
  private readonly podChips: Mesh[] = [];
  private readonly podMats: PBRMaterial[] = [];
  private readonly pausePodChips: Mesh[] = [];
  private readonly tagPods: DiegeticTag;
  private readonly tagPause: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'worker-pods',
      indexLabel: '04',
      title: 'Pod & Node Bays',
      accentHex: STUDIO_COLORS.workerPods,
      position: new Vector3(-0.6, 0, -5.6),
      focusOffset: new Vector3(0, 0.6, 0),
      badgeHeight: 2.3,
    });

    // Wide low-profile liquid-glass orchestration dock with official Kubernetes Pod logo
    this.buildLiquidPillNode(9.4, 4.0, STUDIO_COLORS.workerPods, {
      id: 'k8s-pod',
      offsetX: -3.25,
      diameter: 2.25,
    });

    // 10 sleek flat hexagonal Kubernetes Pod chips (2 rows x 5 cols — zero boxy towers!)
    for (let i = 0; i < 10; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const x = -1.35 + col * 1.05;
      const z = -0.68 + row * 1.36;

      // Subtle recessed socket ring
      const socket = MeshBuilder.CreateTorus(
        `podSocket_${i}`,
        { diameter: 0.78, thickness: 0.045, tessellation: 6 },
        scene,
      );
      socket.parent = this.root;
      socket.position.set(x, 0.35, z);
      socket.material = mats.metal(`podSocketMat_${i}`, '#334155', 0.35);
      socket.isPickable = false;

      // Flat beveled hexagonal pod chip (tessellation: 6 = iconic K8s pod silhouette!)
      const chip = MeshBuilder.CreateCylinder(
        `podChip_${i}`,
        { diameter: 0.74, height: 0.28, tessellation: 6 },
        scene,
      );
      chip.parent = this.root;
      chip.position.set(x, 0.5, z);
      const pMat = mats.accent(`podMat_${i}`, STUDIO_COLORS.running, 0.45, true);
      chip.material = pMat;
      chip.setEnabled(false);
      this.registerPickable(chip);
      this.podChips.push(chip);
      this.podMats.push(pMat);
    }

    // 2 Dedicated Frosted-Gold Pause Pod hex chips on the right bay (Stage 4 & 5!)
    for (let i = 0; i < 2; i++) {
      const z = -0.68 + i * 1.36;
      const pauseChip = MeshBuilder.CreateCylinder(
        `pausePod_${i}`,
        { diameter: 0.78, height: 0.26, tessellation: 6 },
        scene,
      );
      pauseChip.parent = this.root;
      pauseChip.position.set(3.85, 0.5, z);
      pauseChip.material = mats.liquidGlass(`pausePodMat_${i}`, STUDIO_COLORS.pausePod, 0.58);
      this.registerPickable(pauseChip);
      this.pausePodChips.push(pauseChip);
    }

    this.tagPods = this.createTag('podsCount', new Vector3(0.4, 1.55, 0), 2.5);
    this.tagPause = this.createTag('pauseInfo', new Vector3(3.85, 1.65, 0), 2.5);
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

    for (let i = 0; i < this.podChips.length; i++) {
      const pod = bySlot.get(i);
      const mesh = this.podChips[i];
      if (!pod) {
        mesh.setEnabled(false);
        continue;
      }
      mesh.setEnabled(true);
      const c = hex(this.colorForPhase(pod.phase));
      this.podMats[i].albedoColor = c;
      this.podMats[i].emissiveColor = c.scale(0.5);

      const targetY = pod.phase === 'Running' ? 0.56 : pod.phase === 'Terminating' ? 0.36 : 0.44;
      mesh.position.y += (targetY - mesh.position.y) * Math.min(1, dt * 8);
    }

    const showPause = snap.stage >= 4;
    for (let i = 0; i < this.pausePodChips.length; i++) {
      const pm = this.pausePodChips[i];
      pm.setEnabled(showPause);
      if (!showPause) continue;
      const isPreempted = i >= snap.pausePodsSeated;
      const targetY = isPreempted ? 1.35 + Math.sin(snap.simTime * 5) * 0.08 : 0.52;
      pm.position.y += (targetY - pm.position.y) * Math.min(1, dt * 6);
    }
  }
}
