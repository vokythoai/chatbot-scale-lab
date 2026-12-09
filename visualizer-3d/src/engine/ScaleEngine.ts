import { TOPOLOGY, type StageNumber } from '../model/topology';
import { LiveModel } from './LiveModel';
import { LiveTelemetryClient } from './LiveTelemetryClient';
import { SimModel } from './SimModel';
import type { DataMode, EngineState, FlowPathDef } from './types';

const RING = 2048;
const WARMUP_SEC = 22;

/** Chooses between the simulation and LIVE telemetry and buffers flow events for the scene. */
export class ScaleEngine {
  readonly state: EngineState;
  private sim!: SimModel;
  private live!: LiveModel;
  private readonly client = new LiveTelemetryClient();
  private readonly ring = new Int32Array(RING);
  private ringHead = 0;
  private ringSize = 0;
  private recording = true;
  private liveTimer = 0;
  onStageChange?: (stage: StageNumber) => void;

  constructor(stage: StageNumber) {
    this.state = {
      stage,
      mode: 'simulation',
      liveConnected: false,
      liveEndpoint: this.client.getEndpoint(),
      usersTarget: 0,
      autoWaves: true,
      nodes: new Map(),
      version: 0,
    };
    this.client.onStageDetected = (next) => {
      if (this.state.mode === 'live' && next !== this.state.stage) {
        this.setStage(next);
        this.onStageChange?.(next);
      }
    };
    this.setStage(stage);
  }

  get paths(): readonly FlowPathDef[] {
    return this.sim.paths;
  }

  private push = (path: number): void => {
    if (!this.recording || this.ringSize >= RING) return;
    this.ring[(this.ringHead + this.ringSize) % RING] = path;
    this.ringSize++;
  };

  /** Hands buffered flow events to the scene. */
  drainFlows(cb: (path: number) => void): void {
    while (this.ringSize > 0) {
      cb(this.ring[this.ringHead]);
      this.ringHead = (this.ringHead + 1) % RING;
      this.ringSize--;
    }
  }

  setStage(stage: StageNumber): void {
    const prevAuto = this.sim?.autoWaves ?? true;
    const prevUsers = this.sim?.manualUsers ?? 40;
    this.state.stage = stage;
    const topo = TOPOLOGY[stage];
    this.sim = new SimModel(topo, this.push);
    this.sim.autoWaves = prevAuto;
    this.sim.manualUsers = prevUsers;
    // Warm up so the first frame shows modelled steady state rather than an empty cluster.
    this.recording = false;
    const now = new Date();
    for (let i = 0; i < WARMUP_SEC * 20; i++) this.sim.step(0.05, now);
    this.recording = true;
    this.ringHead = 0;
    this.ringSize = 0;

    const signal = this.sim.paths.map((p, i) => (p.kind === 'signal' ? i : -1)).filter((i) => i >= 0);
    const request = this.sim.paths.findIndex((p) => p.kind === 'request');
    const response = this.sim.paths.findIndex((p) => p.kind === 'response' && p.hops.length > 2);
    this.live = new LiveModel(topo, this.push, request, response, signal);
    this.syncState();
  }

  setMode(mode: DataMode, endpoint?: string): void {
    this.state.mode = mode;
    if (mode === 'live') this.client.start(endpoint);
    else this.client.stop();
    this.syncState();
  }

  setUsers(n: number): void {
    this.sim.autoWaves = false;
    this.sim.manualUsers = Math.max(0, Math.min(200, Math.round(n)));
    this.syncState();
  }

  setAutoWaves(on: boolean): void {
    this.sim.autoWaves = on;
    this.syncState();
  }

  burst(): void {
    this.sim.burst();
  }

  drain(): void {
    this.sim.drain();
    this.syncState();
  }

  get manualUsers(): number {
    return this.sim.manualUsers;
  }

  step(dt: number): void {
    const clamped = Math.min(dt, 0.1);
    if (this.state.mode === 'live') {
      this.liveTimer += clamped;
      this.live.update(clamped, this.client.latest());
      if (this.liveTimer >= 0.1) {
        this.liveTimer = 0;
        this.syncState();
      }
      return;
    }
    const version = this.sim.viewVersion;
    this.sim.step(clamped, new Date());
    if (this.sim.viewVersion !== version) this.syncState();
  }

  private syncState(): void {
    const s = this.state;
    s.nodes = s.mode === 'live' ? this.live.nodes : this.sim.nodes;
    s.liveConnected = this.client.isConnected();
    s.liveEndpoint = this.client.getEndpoint();
    s.usersTarget = this.sim.usersTarget;
    s.autoWaves = this.sim.autoWaves;
    s.version++;
  }

  dispose(): void {
    this.client.stop();
  }
}
