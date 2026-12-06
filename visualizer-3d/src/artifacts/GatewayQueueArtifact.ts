import { Mesh, MeshBuilder, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class GatewayQueueArtifact extends BaseArtifact {
  private readonly wsPillars: Mesh[] = [];
  private readonly queueBlocks: Mesh[] = [];
  private readonly shellBox: Mesh;
  private readonly tagMode: DiegeticTag;
  private readonly tagDepth: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'gateway-queue',
      indexLabel: '02',
      title: 'Gateway & Queue',
      accentHex: STUDIO_COLORS.gatewayQueue,
      position: new Vector3(-3.6, 0, -4.6),
      focusOffset: new Vector3(0, 1.5, 0),
      badgeHeight: 4.6,
    });

    this.buildPlinth(5.2, 4.4, STUDIO_COLORS.gatewayQueue);

    // 2 Persistent WebSocket/SSE Gateway pillars (highlighted in Stage 3-5)
    for (let i = 0; i < 2; i++) {
      const p = MeshBuilder.CreateBox(`wsPillar_${i}`, { width: 0.85, height: 2.2, depth: 1.1 }, scene);
      p.parent = this.root;
      p.position.set(-1.55, 1.46, -0.75 + i * 1.5);
      p.material = mats.accent(`wsPillarMat_${i}`, STUDIO_COLORS.gatewayQueue, 0.1);
      this.registerShadow(p);
      this.registerPickable(p);
      this.wsPillars.push(p);
    }

    // Cutaway queue chamber housing 16 stacked 3D message blocks
    const shellMat = mats.cutawayShell('queueShell', STUDIO_COLORS.usersEdge, 0.86);
    this.registerShell(shellMat);

    this.shellBox = MeshBuilder.CreateBox('queueChamber', { width: 2.5, height: 2.4, depth: 3.1 }, scene);
    this.shellBox.parent = this.root;
    this.shellBox.position.set(0.85, 1.56, 0);
    this.shellBox.material = shellMat;
    this.registerPickable(this.shellBox);

    for (let i = 0; i < 16; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2) % 4;
      const layer = Math.floor(i / 8);
      const blk = MeshBuilder.CreateBox(`qBlock_${i}`, { width: 0.72, height: 0.34, depth: 0.56 }, scene);
      blk.parent = this.root;
      blk.position.set(0.4 + col * 0.9, 0.62 + layer * 0.44, -1.05 + row * 0.7);
      blk.material = mats.accent(`qBlockMat_${i}`, STUDIO_COLORS.usersEdge, 0.12);
      blk.isPickable = false;
      this.queueBlocks.push(blk);
    }

    this.tagMode = this.createTag('gwMode', new Vector3(-1.5, 3.05, 0), 2.3);
    this.tagDepth = this.createTag('qDepth', new Vector3(0.95, 3.25, 0), 2.4);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    if (snap.stage === 1) {
      return {
        title: 'Direct HTTP Ingress',
        status: snap.timeoutRatePerc > 10 ? `OVERFLOW! ${snap.timeoutRatePerc.toFixed(0)}% timeout` : 'No Queue / Direct Pass',
        accent: snap.timeoutRatePerc > 10 ? STUDIO_COLORS.danger : STUDIO_COLORS.slateDark,
      };
    }
    if (snap.stage === 2) {
      return {
        title: 'KEDA HTTP Interceptor',
        status: `Buffered: ${snap.interceptorBuffered} req (0→1 Hold)`,
        accent: STUDIO_COLORS.autoscaler,
      };
    }
    return {
      title: 'WS Gateway + Redis Stream',
      status: `GW: ${snap.gatewayReplicas} (PDB) · Lag: ${snap.queueDepth}`,
      accent: STUDIO_COLORS.gatewayQueue,
    };
  }

  protected updateTags(snap: ChatbotSimSnapshot): void {
    if (snap.stage === 1) {
      this.setTag(this.tagMode, 'SYNC HTTP', STUDIO_COLORS.danger, snap.timeoutRatePerc > 10);
      this.setTag(this.tagDepth, `DROPPED: ${snap.timeoutRatePerc.toFixed(0)}%`, STUDIO_COLORS.danger, snap.timeoutRatePerc > 10);
    } else if (snap.stage === 2) {
      this.setTag(this.tagMode, 'HTTP INTERCEPT', STUDIO_COLORS.autoscaler, false);
      this.setTag(this.tagDepth, `HOLDING: ${snap.interceptorBuffered}`, STUDIO_COLORS.autoscaler, snap.interceptorBuffered > 0);
    } else {
      this.setTag(this.tagMode, `WS GW x${snap.gatewayReplicas} (PDB)`, STUDIO_COLORS.gatewayQueue, true);
      this.setTag(this.tagDepth, `STREAM LAG: ${snap.queueDepth}`, STUDIO_COLORS.usersEdge, snap.queueDepth > 12);
    }
  }

  protected onUpdate(dt: number, snap: ChatbotSimSnapshot): void {
    const showWs = snap.stage >= 3;
    for (const p of this.wsPillars) {
      const targetScaleY = showWs ? 1.0 : 0.32;
      p.scaling.y += (targetScaleY - p.scaling.y) * Math.min(1, dt * 6);
      p.position.y = 0.36 + 1.1 * p.scaling.y;
    }

    const activeCount = Math.min(this.queueBlocks.length, Math.ceil((snap.queueDepth / 100) * this.queueBlocks.length));
    for (let i = 0; i < this.queueBlocks.length; i++) {
      const visible = i < activeCount;
      this.queueBlocks[i].setEnabled(visible);
    }
  }
}
