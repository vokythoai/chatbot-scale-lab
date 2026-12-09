import type { StageNumber } from '../model/topology';

export type DataMode = 'simulation' | 'live';
export type PodPhase = 'Pending' | 'ContainerCreating' | 'Running' | 'Terminating';
export type NodeStatus = 'idle' | 'ok' | 'saturated' | 'failing';

export interface PodView {
  id: number;
  /** Stable grid position on the block. */
  slot: number;
  phase: PodPhase;
  /** 0..1 progress through the current phase. */
  progress: number;
  /** Busy slots on this pod. */
  busy: number;
  /** Pause pod evicted by a higher-priority pod and waiting to reschedule. */
  preempted: boolean;
}

export interface NodeState {
  readonly id: string;
  desired: number;
  ready: number;
  pods: PodView[];
  /** Slots (or sessions) in use. */
  busy: number;
  /** Ready pods × slots per pod; 0 when the node has no slot model. */
  capacity: number;
  /** Requests waiting in front of this component. */
  waiting: number;
  waitingLabel: string;
  status: NodeStatus;
  /** Short state line drawn under the block label. */
  note: string;
  /** Inspector rows: [label, value]. */
  facts: Array<[string, string]>;
}

/** A dot travelling along a chain of edges. */
export interface FlowPathDef {
  readonly kind: 'request' | 'response' | 'signal';
  /** Each hop: index into the stage edge list and travel direction. */
  readonly hops: ReadonlyArray<{ edge: number; reverse: boolean }>;
}

export interface EngineState {
  stage: StageNumber;
  mode: DataMode;
  liveConnected: boolean;
  liveEndpoint: string;
  usersTarget: number;
  autoWaves: boolean;
  nodes: Map<string, NodeState>;
  /** Increments each time node views are refreshed (10 Hz). */
  version: number;
}

/** Shape served by cmd/telemetry-bridge at /api/telemetry. */
export interface LiveTelemetryPayload {
  connected: boolean;
  timestamp: number;
  namespace: string;
  activeStage: number;
  queueDepth: number;
  streamLag?: number;
  streamPending?: number;
  vllmWaiting: number;
  vllmRunning: number;
  vllmKvCache: number;
  vllmTtftMs: number;
  inflightUsers?: number;
  apiInflight?: number;
  gatewayStreams?: number;
  workerActiveJobs?: number;
  avgPodCpuPerc: number;
  desiredReplicas: number;
  pausePodsActive: number;
  pausePodsPending: number;
  cacheHitRate: number;
  blockedCount: number;
  rateLimitCount: number;
  pods: Array<{ name: string; role: string; phase: string }>;
  deployments?: Array<{ name: string; desired: number; ready: number }>;
}

export function emptyNodeState(id: string): NodeState {
  return {
    id,
    desired: 0,
    ready: 0,
    pods: [],
    busy: 0,
    capacity: 0,
    waiting: 0,
    waitingLabel: '',
    status: 'idle',
    note: '',
    facts: [],
  };
}
