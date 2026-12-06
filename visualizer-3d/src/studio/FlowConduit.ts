import {
  Color3,
  Curve3,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import type { ConduitId, FlowPulseEvent } from '../engine/types';
import { hex } from './palette';

export interface ConduitConfig {
  id: ConduitId;
  points: Vector3[];
  colorHex: string;
  radius?: number;
  label: string;
}

interface ActivePacket {
  mesh: Mesh;
  t: number;
  speed: number;
  reverse: boolean;
}

export class FlowConduit {
  public readonly id: ConduitId;
  public readonly root: TransformNode;
  private readonly tube: Mesh;
  private readonly coreLine: Mesh;
  private readonly pathPoints: Vector3[];
  private readonly packetMat: StandardMaterial;
  private readonly tubeMat: PBRMaterial;
  private readonly packets: ActivePacket[] = [];
  private readonly beadPool: Mesh[] = [];

  constructor(private readonly scene: Scene, config: ConduitConfig) {
    this.id = config.id;
    this.root = new TransformNode(`conduit_${config.id}`, scene);

    const curve = Curve3.CreateCatmullRomSpline(config.points, 20, false);
    this.pathPoints = curve.getPoints();
    const radius = config.radius ?? 0.095;

    // Outer liquid-glass fiber jacket
    this.tube = MeshBuilder.CreateTube(
      `tube_${config.id}`,
      { path: this.pathPoints, radius, tessellation: 12, cap: Mesh.CAP_ALL },
      scene,
    );
    this.tube.parent = this.root;
    this.tube.isPickable = false;

    const accent = hex(config.colorHex);
    this.tubeMat = new PBRMaterial(`tubeMat_${config.id}`, scene);
    this.tubeMat.albedoColor = Color3.Lerp(hex('#1e293b'), accent, 0.35);
    this.tubeMat.metallic = 0.2;
    this.tubeMat.roughness = 0.1;
    this.tubeMat.clearCoat.isEnabled = true;
    this.tubeMat.clearCoat.intensity = 1.0;
    this.tubeMat.alpha = 0.28;
    this.tubeMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    this.tube.material = this.tubeMat;

    // Glowing luminous optical core
    this.coreLine = MeshBuilder.CreateTube(
      `core_${config.id}`,
      { path: this.pathPoints, radius: radius * 0.3, tessellation: 8 },
      scene,
    );
    this.coreLine.parent = this.root;
    this.coreLine.isPickable = false;

    const coreMat = new StandardMaterial(`coreMat_${config.id}`, scene);
    coreMat.diffuseColor = accent;
    coreMat.emissiveColor = accent.scale(0.65);
    coreMat.specularColor = Color3.Black();
    coreMat.disableLighting = true;
    this.coreLine.material = coreMat;

    // Bright glass-orb energy packets
    this.packetMat = new StandardMaterial(`packetMat_${config.id}`, scene);
    this.packetMat.diffuseColor = Color3.White();
    this.packetMat.emissiveColor = Color3.Lerp(accent, Color3.White(), 0.45);
    this.packetMat.specularColor = Color3.White();
    this.packetMat.disableLighting = true;
  }

  public spawnPulse(reverse = false, intensity = 1): void {
    if (this.packets.length > 14) return;
    let bead = this.beadPool.pop();
    if (!bead) {
      bead = MeshBuilder.CreateSphere(`bead_${this.id}_${this.packets.length}`, { diameter: 0.28, segments: 10 }, this.scene);
      bead.parent = this.root;
      bead.material = this.packetMat;
      bead.isPickable = false;
    }
    const scale = Math.min(1.3, Math.max(0.85, intensity));
    bead.scaling.setAll(scale);
    bead.setEnabled(true);

    const startIdx = reverse ? this.pathPoints.length - 1 : 0;
    bead.position.copyFrom(this.pathPoints[startIdx]);
    this.packets.push({ mesh: bead, t: 0, speed: 0.82 + Math.random() * 0.14, reverse });
  }

  public setVisibilityFactor(alpha: number): void {
    const visible = alpha > 0.03;
    this.root.setEnabled(visible);
    if (visible) this.tubeMat.alpha = 0.28 * alpha;
  }

  public update(dt: number): void {
    for (let i = this.packets.length - 1; i >= 0; i--) {
      const p = this.packets[i];
      p.t += dt * p.speed;
      if (p.t >= 1) {
        p.mesh.setEnabled(false);
        this.beadPool.push(p.mesh);
        this.packets.splice(i, 1);
        continue;
      }
      const u = p.reverse ? 1 - p.t : p.t;
      const fIdx = u * (this.pathPoints.length - 1);
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(this.pathPoints.length - 1, i0 + 1);
      const frac = fIdx - i0;
      Vector3.LerpToRef(this.pathPoints[i0], this.pathPoints[i1], frac, p.mesh.position);
    }
  }
}

export class ConduitNetwork {
  private readonly conduits = new Map<ConduitId, FlowConduit>();

  constructor(private readonly scene: Scene) {}

  public add(config: ConduitConfig): FlowConduit {
    const c = new FlowConduit(this.scene, config);
    this.conduits.set(config.id, c);
    return c;
  }

  public emit(events: FlowPulseEvent[]): void {
    for (const ev of events) {
      const c = this.conduits.get(ev.conduit);
      if (c && c.root.isEnabled()) {
        c.spawnPulse(Boolean(ev.reverse), ev.intensity ?? 1);
      }
    }
  }

  public setEnabled(id: ConduitId, enabled: boolean): void {
    const c = this.conduits.get(id);
    if (c) c.setVisibilityFactor(enabled ? 1 : 0);
  }

  public setAllVisible(visible: boolean): void {
    for (const c of this.conduits.values()) {
      c.setVisibilityFactor(visible ? 1 : 0);
    }
  }

  public update(dt: number): void {
    for (const c of this.conduits.values()) {
      c.update(dt);
    }
  }
}
