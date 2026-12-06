import {
  Animation,
  ArcRotateCamera,
  CubicEase,
  EasingFunction,
  Scene,
  Vector3,
} from '@babylonjs/core';
import type { ComponentId, ZoomTier } from '../engine/types';

export interface CameraPreset {
  target: Vector3;
  alpha: number;
  beta: number;
  radius: number;
}

export const OVERVIEW_PRESET: CameraPreset = {
  target: new Vector3(-1.15, 0.3, -0.4),
  alpha: -Math.PI * 0.5, // Standard architectural front-on view: -X = Left, +X = Right, +Z = Top Control Plane
  beta: Math.PI * 0.28,
  radius: 43,
};

export class CameraRig {
  public readonly camera: ArcRotateCamera;
  public focusedId: ComponentId | null = null;
  private focusPositions = new Map<ComponentId, Vector3>();

  constructor(private readonly scene: Scene, canvas: HTMLCanvasElement) {
    this.camera = new ArcRotateCamera(
      'studioCamera',
      OVERVIEW_PRESET.alpha,
      OVERVIEW_PRESET.beta,
      OVERVIEW_PRESET.radius,
      OVERVIEW_PRESET.target.clone(),
      scene,
    );

    this.camera.fov = 0.48;
    this.camera.minZ = 0.05;
    this.camera.maxZ = 220;
    this.camera.lowerRadiusLimit = 5.5;
    this.camera.upperRadiusLimit = 72;
    this.camera.lowerBetaLimit = Math.PI * 0.16;
    this.camera.upperBetaLimit = Math.PI * 0.39;
    this.camera.wheelDeltaPercentage = 0.05;
    this.camera.inertia = 0.78;
    this.camera.panningSensibility = 120;
    this.camera.attachControl(canvas, false);
  }

  public registerComponentFocus(id: ComponentId, pos: Vector3): void {
    this.focusPositions.set(id, pos.clone());
  }

  public flyToOverview(): void {
    this.focusedId = null;
    this.animateTo(OVERVIEW_PRESET);
  }

  public focusComponent(id: ComponentId, tier: 'meso' | 'micro' = 'micro'): void {
    const pos = this.focusPositions.get(id);
    if (!pos) return;
    this.focusedId = id;
    this.animateTo({
      target: pos.clone(),
      alpha: -Math.PI * 0.5,
      beta: Math.PI * 0.27,
      radius: tier === 'micro' ? 12.0 : 18.0,
    });
  }

  public computeZoomState(): { tier: ZoomTier; nearestId: ComponentId | null; revealFactor: number } {
    const r = this.camera.radius;
    let tier: ZoomTier = 'MACRO';
    if (r < 14.5) tier = 'MICRO';
    else if (r < 23.5) tier = 'MESO';

    const revealFactor = Math.max(0, Math.min(1, (24 - r) / 11));

    let nearestId: ComponentId | null = this.focusedId;
    if (!nearestId) {
      let bestDist = Infinity;
      for (const [id, pos] of this.focusPositions.entries()) {
        const d = Vector3.Distance(this.camera.target, pos);
        if (d < bestDist) {
          bestDist = d;
          nearestId = id;
        }
      }
    }
    return { tier, nearestId, revealFactor };
  }

  private animateTo(preset: CameraPreset): void {
    this.scene.stopAnimation(this.camera);
    const fps = 60;
    const frames = 34;
    const ease = new CubicEase();
    ease.setEasingMode(EasingFunction.EASINGMODE_EASEINOUT);

    const animScalar = (prop: string, from: number, to: number) => {
      const a = new Animation(`cam_${prop}`, prop, fps, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CONSTANT);
      a.setKeys([
        { frame: 0, value: from },
        { frame: frames, value: to },
      ]);
      a.setEasingFunction(ease);
      return a;
    };

    const targetAnim = new Animation('cam_target', 'target', fps, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CONSTANT);
    targetAnim.setKeys([
      { frame: 0, value: this.camera.target.clone() },
      { frame: frames, value: preset.target.clone() },
    ]);
    targetAnim.setEasingFunction(ease);

    this.camera.animations = [
      targetAnim,
      animScalar('alpha', this.camera.alpha, preset.alpha),
      animScalar('beta', this.camera.beta, preset.beta),
      animScalar('radius', this.camera.radius, preset.radius),
    ];
    this.scene.beginAnimation(this.camera, 0, frames, false);
  }
}
