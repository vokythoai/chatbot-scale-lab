export type StageNumber = 1 | 2 | 3 | 4 | 5;

export type DataSourceMode = 'simulation' | 'live';

export type ComponentId =
  | 'users-edge'
  | 'gateway-queue'
  | 'autoscaler-brain'
  | 'worker-pods'
  | 'llm-engine';

export type ZoomTier = 'MACRO' | 'MESO' | 'MICRO';

export type PodPhase = 'Pending' | 'ContainerCreating' | 'Running' | 'Terminating';

export type ConduitId =
  | 'users-to-gateway'
  | 'gateway-to-workers'
  | 'scaler-to-source'
  | 'scaler-to-pods'
  | 'workers-to-llm'
  | 'llm-to-scaler'
  | 'stream-feedback';

export interface StageDefinition {
  stage: StageNumber;
  shortTitle: string;
  title: string;
  bottleneck: string;
  solution: string;
  manifestPath: string;
  accentHex: string;
}

export const STAGE_DEFINITIONS: Record<StageNumber, StageDefinition> = {
  1: {
    stage: 1,
    shortTitle: '01 · Naive CPU HPA',
    title: 'Stage 01: Naive CPU-Based HPA',
    bottleneck: 'CPU stays ~12% (I/O-bound wait) while user requests saturate and timeout.',
    solution: 'Reproduce the classic HPA blind spot before introducing KEDA.',
    manifestPath: 'stages/01-naive-hpa/manifests.yaml',
    accentHex: '#dc2626',
  },
  2: {
    stage: 2,
    shortTitle: '02 · KEDA HTTP 0→N',
    title: 'Stage 02: KEDA HTTP Add-on (Scale-to-Zero)',
    bottleneck: 'Fixed I/O blind spot, but direct HTTP scale-to-zero breaks long SSE/WS chats.',
    solution: 'HTTP Interceptor buffers cold starts & scales 0↔N by concurrentRequests.',
    manifestPath: 'stages/02-keda-http-scale-to-zero/manifests.yaml',
    accentHex: '#d95b16',
  },
  3: {
    stage: 3,
    shortTitle: '03 · WS + Queue',
    title: 'Stage 03: Decoupled WS Gateway + Redis Streams',
    bottleneck: 'Safe sessions & queue bursts, but GPU LLM needs engine-level metrics.',
    solution: 'Persistent WS Gateway (min=2, PDB) + Redis Streams + KEDA RAG Workers (0↔12).',
    manifestPath: 'stages/03-decoupled-queue-ws/manifests.yaml',
    accentHex: '#4f46e5',
  },
  4: {
    stage: 4,
    shortTitle: '04 · vLLM + PausePods',
    title: 'Stage 04: vLLM Prometheus + Cron + Pause Pods',
    bottleneck: 'Compute & GPU scale cleanly, but spam/PII/loops can still burn token budgets.',
    solution: 'Scale on vllm:num_requests_waiting & KV-cache + Asymmetric Cooldown + CPU Pause Pods.',
    manifestPath: 'stages/04-vllm-prometheus-pause/manifests.yaml',
    accentHex: '#0284c7',
  },
  5: {
    stage: 5,
    shortTitle: '05 · Prod SSE + Memory',
    title: 'Stage 05: HTTP SSE, Guardrails & 3-Tier Memory',
    bottleneck: 'Full production stack: TTFT, token cost, tenant safety & long-term recall balanced.',
    solution: 'HTTP SSE Streaming + Rate Limit + Semantic Cache + HMAC + 3-Tier Memory (Valkey, Floci DynamoDB/S3, pgvector).',
    manifestPath: 'stages/05-production-guardrails/manifests.yaml',
    accentHex: '#34d399',
  },
};

export interface PodInstance {
  id: string;
  slotIndex: number;
  phase: PodPhase;
  phaseProgress: number;
  role: 'chatbot' | 'worker' | 'vllm' | 'pause';
}

export interface FlowPulseEvent {
  id: number;
  conduit: ConduitId;
  reverse?: boolean;
  intensity?: number;
  colorOverride?: string;
}

export interface SimLogEntry {
  id: number;
  time: number;
  actor: 'TRAFFIC' | 'GUARD' | 'QUEUE' | 'KEDA' | 'HPA' | 'NODE' | 'VLLM';
  message: string;
}

export interface LiveTelemetryPayload {
  connected: boolean;
  timestamp: number;
  namespace: string;
  activeStage: number;
  queueDepth: number;
  vllmWaiting: number;
  vllmRunning: number;
  vllmKvCache: number;
  vllmTtftMs: number;
  inflightUsers?: number;
  avgPodCpuPerc: number;
  desiredReplicas: number;
  pausePodsActive: number;
  pausePodsPending: number;
  cacheHitRate: number;
  blockedCount: number;
  rateLimitCount: number;
  pods: Array<{ name: string; role: string; phase: string }>;
}

export interface ChatbotSimSnapshot {
  simTime: number;
  stage: StageNumber;
  mode: DataSourceMode;
  liveConnected: boolean;
  liveEndpoint: string;
  paused: boolean;
  autoWaves: boolean;
  waveLabel: string;

  // Demand & Edge metrics
  concurrentUsers: number;
  effectiveDemand: number;
  cpuUtilPerc: number;
  p99TtftMs: number;
  timeoutRatePerc: number;

  // Stage 5 Guardrails
  guardrailsActive: boolean;
  semanticCacheHitRate: number;
  blockedPerSec: number;
  rateLimitedPerSec: number;
  costPer1MTokensUsd: number;

  // Gateway & Queue
  gatewayReplicas: number;
  interceptorBuffered: number;
  queueDepth: number;

  // Autoscaler Brain
  scalerModeLabel: string;
  scalerStatus: 'BLIND_CPU' | 'IDLE_ZERO' | 'ACTIVATING' | 'SCALING_UP' | 'COOLDOWN_HOLD' | 'STEADY';
  pollProgress: number;
  cooldownProgress: number; // 0..1
  cronPrewarmActive: boolean;
  desiredPods: number;
  maxPods: number;

  // Compute & Pause Pods
  pods: PodInstance[];
  runningPods: number;
  pendingPods: number;
  pausePodsSeated: number;
  pausePodsPreempted: number;
  nodeWarmingProgress: number; // 0..1 when pause pod triggers backfill

  // vLLM GPU Engine
  vllmReplicas: number;
  vllmRunningBatch: number;
  vllmWaitingQueue: number;
  vllmKvCachePerc: number; // 0..1
  gpuUtilIllusionPerc: number; // ~92% whenever >=1 active request

  logs: SimLogEntry[];
}
