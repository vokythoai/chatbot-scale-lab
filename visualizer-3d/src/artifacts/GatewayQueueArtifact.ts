import { Mesh, MeshBuilder, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { ChatbotSimSnapshot } from '../engine/types';
import { STUDIO_COLORS, type StudioMaterialFactory } from '../studio/palette';
import { BaseArtifact, type DiegeticTag } from './BaseArtifact';

export class GatewayQueueArtifact extends BaseArtifact {
  private readonly wsNodes: Mesh[] = [];
  private readonly queueTokens: Mesh[] = [];
  private readonly tagMode: DiegeticTag;
  private readonly tagDepth: DiegeticTag;

  constructor(scene: Scene, mats: StudioMaterialFactory, shadowGen: ShadowGenerator) {
    super(scene, mats, shadowGen, {
      id: 'gateway-queue',
      indexLabel: '02',
      title: 'Gateway & Queue',
      accentHex: STUDIO_COLORS.gatewayQueue,
      position: new Vector3(-1.0, 0, -0.4),
      focusOffset: new Vector3(0, 0.6, 0),
      badgeHeight: 2.35,
    });

    this.buildLiquidPillNode(5.6, 3.6, STUDIO_COLORS.gatewayQueue, {
      id: 'envoy',
      offsetX: -1.45,
      diameter: 2.2,
    });

    // 2 flat luminous WS/SSE Gateway indicator rings stacked subtly near the gateway orb
    for (let i = 0; i < 2; i++) {
      const disc = MeshBuilder.CreateCylinder(
        `wsNode_${i}`,
        { diameter: 0.62, height: 0.16, tessellation: 24 },
        scene,
      );
      disc.parent = this.root;
      disc.position.set(0.15, 0.42, -0.68 + i * 1.36);
      disc.material = mats.accent(`wsNodeMat_${i}`, STUDIO_COLORS.gatewayQueue, 0.55);
      this.registerPickable(disc);
      this.wsNodes.push(disc);
    }

    // Translucent horizontal glass stream channel (replaces tall warehouse box!)
    const shellMat = mats.cutawayShell('queueTubeShell', STUDIO_COLORS.usersEdge, 0.34);
    this.registerShell(shellMat);
    const channel = MeshBuilder.CreateCapsule(
      'queueChannelGlass',
      { radius: 0.42, height: 2.25, tessellation: 20 },
      scene,
    );
    channel.parent = this.root;
    channel.rotation.x = Math.PI / 2;
    channel.position.set(1.45, 0.58, 0);
    channel.material = shellMat;
    this.registerPickable(channel);

    // 10 glowing horizontal stream message capsules inside the glass channel
    for (let i = 0; i < 10; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const token = MeshBuilder.CreateCapsule(
        `qToken_${i}`,
        { radius: 0.11, height: 0.42, tessellation: 12 },
        scene,
      );
      token.parent = this.root;
      token.rotation.z = Math.PI / 2;
      token.position.set(1.22 + col * 0.48, 0.56, -0.84 + row * 0.42);
      token.material = mats.accent(`qTokenMat_${i}`, STUDIO_COLORS.usersEdge, 0.58);
      token.isPickable = false;
      this.queueTokens.push(token);
    }

    this.tagMode = this.createTag('gwMode', new Vector3(-1.3, 1.55, 0), 2.3);
    this.tagDepth = this.createTag('qDepth', new Vector3(1.35, 1.65, 0), 2.4);
  }

  protected getMacroInfo(snap: ChatbotSimSnapshot) {
    if (snap.stage === 1) {
      return {
        title: 'Direct HTTP Ingress',
        status: snap.timeoutRatePerc > 10 ? `OVERFLOW! ${snap.timeoutRatePerc.toFixed(0)}% timeout` : 'No Queue / Direct Pass',
        accent: snap.timeoutRatePerc > 10 ? STUDIO_COLORS.danger : STUDIO_COLORS.slateMuted,
      };
    }
    if (snap.stage === 2) {
      return {
        title: 'KEDA HTTP Interceptor',
        status: `Buffered: ${snap.interceptorBuffered} req (0→1 Hold)`,
        accent: STUDIO_COLORS.autoscaler,
      };
    }
    if (snap.stage === 5) {
      return {
        title: 'HTTP SSE + Valkey / 3-Tier Mem',
        status: `SSE GW:${snap.gatewayReplicas} (PDB) · Cache:${Math.round(snap.semanticCacheHitRate * 100)}%`,
        accent: STUDIO_COLORS.gatewayQueue,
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
    if (snap.stage === 1) {
      this.setNodeIcon('envoy', STUDIO_COLORS.slateMuted);
    } else if (snap.stage === 2) {
      this.setNodeIcon('keda', STUDIO_COLORS.autoscaler);
    } else {
      this.setNodeIcon('redis', '#ff4438');
    }
    const showWs = snap.stage >= 3;
    for (const d of this.wsNodes) {
      const targetScale = showWs ? 1.0 : 0.35;
      d.scaling.x += (targetScale - d.scaling.x) * Math.min(1, dt * 7);
      d.scaling.z = d.scaling.x;
    }

    const activeCount = Math.min(this.queueTokens.length, Math.ceil((snap.queueDepth / 100) * this.queueTokens.length));
    for (let i = 0; i < this.queueTokens.length; i++) {
      this.queueTokens[i].setEnabled(i < activeCount);
    }
  }
}
