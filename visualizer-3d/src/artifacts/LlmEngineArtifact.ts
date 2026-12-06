import { Mesh, MeshBuilder, PBRMaterial, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, hex, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class LlmEngineArtifact extends BaseArtifact {
  private readonly batchLanes: Mesh[] = [];
  private readonly kvFill: Mesh;
  private readonly kvFillMat: PBRMaterial;
  private readonly waitingStack: Mesh[] = [];
  private readonly tagKv: DiegeticTag;
  private readonly tagWait: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'llm-engine',
      indexLabel: '05',
      title: 'vLLM / GPU Rack',
      accentHex: STUDIO_COLORS.llmEngine,
      position: new Vector3(8.2, 0, 3.4),
      focusOffset: new Vector3(0, 1.6, 0),
      badgeHeight: 4.8,
    });

    this.buildPlinth(5.4, 4.6, STUDIO_COLORS.llmEngine);

    // Cutaway GPU Rack Shell
    const shellMat = mats.cutawayShell('gpuRackShell', STUDIO_COLORS.llmEngine, 0.84);
    this.registerShell(shellMat);
    const rack = MeshBuilder.CreateBox('gpuRackShellMesh', { width: 4.7, height: 2.8, depth: 3.8 }, scene);
    rack.parent = this.root;
    rack.position.set(0, 1.76, 0);
    rack.material = shellMat;
    this.registerPickable(rack);

    // 6 Continuous Batching Slots
    for (let i = 0; i < 6; i++) {
      const lane = MeshBuilder.CreateBox(`batchLane_${i}`, { width: 1.55, height: 0.24, depth: 0.42 }, scene);
      lane.parent = this.root;
      lane.position.set(-1.1, 0.65 + i * 0.36, -0.55);
      lane.material = mats.accent(`batchLaneMat_${i}`, STUDIO_COLORS.llmEngine, 0.16);
      this.batchLanes.push(lane);
    }

    // 3D VRAM KV-Cache Glass Tank
    const kvGlass = MeshBuilder.CreateBox('kvGlass', { width: 1.35, height: 2.3, depth: 1.35 }, scene);
    kvGlass.parent = this.root;
    kvGlass.position.set(1.15, 1.55, -0.35);
    kvGlass.material = mats.glass('kvGlassMat', '#94a3b8', 0.26);

    this.kvFill = MeshBuilder.CreateBox('kvFill', { width: 1.15, height: 2.1, depth: 1.15 }, scene);
    this.kvFill.parent = this.root;
    this.kvFill.position.set(1.15, 1.45, -0.35);
    this.kvFillMat = mats.accent('kvFillMat', STUDIO_COLORS.llmEngine, 0.18, true);
    this.kvFill.material = this.kvFillMat;

    // Waiting Requests Stack (vllm:num_requests_waiting)
    for (let i = 0; i < 8; i++) {
      const wBox = MeshBuilder.CreateBox(`waitBox_${i}`, { width: 0.56, height: 0.22, depth: 0.56 }, scene);
      wBox.parent = this.root;
      wBox.position.set(-1.1 + (i % 2) * 0.68, 0.55 + Math.floor(i / 2) * 0.28, 1.15);
      wBox.material = mats.accent(`waitBoxMat_${i}`, STUDIO_COLORS.pending, 0.2);
      wBox.setEnabled(false);
      this.waitingStack.push(wBox);
    }

    this.tagKv = this.createTag('kvCache', new Vector3(1.15, 3.25, -0.35), 2.3);
    this.tagWait = this.createTag('vllmWait', new Vector3(-1.0, 3.25, 0.9), 2.5);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    return {
      title: `vLLM GPU Rack (x${snap.vllmReplicas})`,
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

    const kvFrac = Math.max(0.08, Math.min(1, snap.vllmKvCachePerc));
    this.kvFill.scaling.y += (kvFrac - this.kvFill.scaling.y) * Math.min(1, dt * 6);
    this.kvFill.position.y = 0.45 + 1.05 * this.kvFill.scaling.y;

    const kvColor = hex(kvFrac > 0.8 ? STUDIO_COLORS.danger : kvFrac > 0.6 ? STUDIO_COLORS.pending : STUDIO_COLORS.llmEngine);
    this.kvFillMat.albedoColor = kvColor;
    this.kvFillMat.emissiveColor = kvColor.scale(0.16);

    const visibleWaiting = Math.min(this.waitingStack.length, snap.vllmWaitingQueue);
    for (let i = 0; i < this.waitingStack.length; i++) {
      this.waitingStack[i].setEnabled(i < visibleWaiting);
    }
  }
}
