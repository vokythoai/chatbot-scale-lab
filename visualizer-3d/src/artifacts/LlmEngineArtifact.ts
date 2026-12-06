import { Mesh, MeshBuilder, PBRMaterial, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, hex, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class LlmEngineArtifact extends BaseArtifact {
  private readonly batchLanes: Mesh[] = [];
  private readonly kvRingCore: Mesh;
  private readonly kvRingMat: PBRMaterial;
  private readonly waitingPills: Mesh[] = [];
  private readonly tagKv: DiegeticTag;
  private readonly tagWait: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'llm-engine',
      indexLabel: '05',
      title: 'vLLM / GPU Engine',
      accentHex: STUDIO_COLORS.llmEngine,
      position: new Vector3(8.2, 0, 3.4),
      focusOffset: new Vector3(0, 0.7, 0),
      badgeHeight: 2.85,
    });

    // Sleek low-profile Liquid-Glass GPU Silicon / Tensor Engine capsule (NO tall building box!)
    this.buildLiquidPillNode(6.0, 4.0, STUDIO_COLORS.llmEngine, {
      type: 'llm',
      offsetX: -1.65,
      diameter: 2.3,
    });

    // 6 sleek horizontal Tensor Batch Lanes laid out flat like a GPU chip diagram
    for (let i = 0; i < 6; i++) {
      const lane = MeshBuilder.CreateCapsule(
        `batchLane_${i}`,
        { radius: 0.07, height: 1.35, tessellation: 12 },
        scene,
      );
      lane.parent = this.root;
      lane.rotation.z = Math.PI / 2;
      lane.position.set(0.32, 0.44, -0.95 + i * 0.38);
      lane.material = mats.accent(`batchLaneMat_${i}`, STUDIO_COLORS.llmEngine, 0.55);
      this.batchLanes.push(lane);
    }

    // Low-profile circular Liquid-Glass VRAM KV-Cache Gauge Ring (replaces tall glass cube!)
    const kvOuter = MeshBuilder.CreateTorus(
      'kvOuterRing',
      { diameter: 1.45, thickness: 0.14, tessellation: 36 },
      scene,
    );
    kvOuter.parent = this.root;
    kvOuter.position.set(1.82, 0.46, -0.25);
    kvOuter.material = mats.liquidGlass('kvGlassMat', '#94a3b8', 0.42);
    this.registerPickable(kvOuter);

    this.kvRingCore = MeshBuilder.CreateCylinder(
      'kvFillCore',
      { diameter: 1.15, height: 0.34, tessellation: 32 },
      scene,
    );
    this.kvRingCore.parent = this.root;
    this.kvRingCore.position.set(1.82, 0.46, -0.25);
    this.kvRingMat = mats.accent('kvFillMat', STUDIO_COLORS.llmEngine, 0.55, true);
    this.kvRingCore.material = this.kvRingMat;

    // Horizontal row of glowing amber waiting-queue pills (vllm:num_requests_waiting)
    for (let i = 0; i < 6; i++) {
      const pill = MeshBuilder.CreateSphere(`waitPill_${i}`, { diameter: 0.24, segments: 12 }, scene);
      pill.parent = this.root;
      pill.position.set(0.95 + i * 0.34, 0.48, 1.15);
      pill.material = mats.accent(`waitPillMat_${i}`, STUDIO_COLORS.pending, 0.68);
      pill.setEnabled(false);
      this.waitingPills.push(pill);
    }

    this.tagKv = this.createTag('kvCache', new Vector3(1.85, 1.55, -0.55), 2.35);
    this.tagWait = this.createTag('vllmWait', new Vector3(0.45, 1.35, 1.4), 2.2);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    return {
      title: `vLLM GPU Engine (x${snap.vllmReplicas})`,
      status: `Wait:${snap.vllmWaitingQueue} · KV:${Math.round(snap.vllmKvCachePerc * 100)}% · TTFT:${Math.round(snap.p99TtftMs)}ms`,
      accent: snap.vllmKvCachePerc > 0.8 ? STUDIO_COLORS.danger : STUDIO_COLORS.llmEngine,
    };
  }

  protected updateTags(snap: ChatbotSimSnapshot): void {
    const kvPct = Math.round(snap.vllmKvCachePerc * 100);
    this.setTag(
      this.tagKv,
      `KV CACHE ${kvPct}% (GPU ${Math.round(snap.gpuUtilIllusionPerc)}%)`,
      kvPct > 80 ? STUDIO_COLORS.danger : STUDIO_COLORS.llmEngine,
      kvPct > 80,
    );
    this.setTag(
      this.tagWait,
      `vllm_waiting: ${snap.vllmWaitingQueue}`,
      snap.vllmWaitingQueue >= 4 ? STUDIO_COLORS.pending : STUDIO_COLORS.gatewayQueue,
      snap.vllmWaitingQueue >= 4,
    );
  }

  protected onUpdate(dt: number, snap: ChatbotSimSnapshot): void {
    const activeLanes = Math.min(this.batchLanes.length, Math.ceil(snap.vllmRunningBatch / 2));
    for (let i = 0; i < this.batchLanes.length; i++) {
      this.batchLanes[i].setEnabled(i < activeLanes);
    }

    const kvFrac = Math.max(0.18, Math.min(1, snap.vllmKvCachePerc));
    this.kvRingCore.scaling.x += (kvFrac - this.kvRingCore.scaling.x) * Math.min(1, dt * 6);
    this.kvRingCore.scaling.z = this.kvRingCore.scaling.x;

    const kvColor = hex(
      kvFrac > 0.8 ? STUDIO_COLORS.danger : kvFrac > 0.6 ? STUDIO_COLORS.pending : STUDIO_COLORS.llmEngine,
    );
    this.kvRingMat.albedoColor = kvColor;
    this.kvRingMat.emissiveColor = kvColor.scale(0.6);

    const visibleWaiting = Math.min(this.waitingPills.length, snap.vllmWaitingQueue);
    for (let i = 0; i < this.waitingPills.length; i++) {
      this.waitingPills[i].setEnabled(i < visibleWaiting);
    }
  }
}
