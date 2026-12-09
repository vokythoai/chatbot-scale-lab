// Single source of truth for what the visualizer draws and simulates.
// Every number below names the file it comes from. Where a stage manifest does not yet
// match the target lab topology (stages 04/05 still call mock-vllm directly from
// chatbot-api), the target topology is used with the stage-03 values for the worker fleet.

export type StageNumber = 1 | 2 | 3 | 4 | 5;
export const STAGES: readonly StageNumber[] = [1, 2, 3, 4, 5];

export type NodeKind =
  | 'external'
  | 'service'
  | 'proxy'
  | 'deployment'
  | 'stream'
  | 'pubsub'
  | 'store'
  | 'monitor'
  | 'controller';
export type Role = 'external' | 'ingress' | 'compute' | 'data' | 'model' | 'control';
export type EdgeKind = 'data' | 'control' | 'metric';
export type RegionKind = 'cluster' | 'namespace' | 'pool' | 'control';

export interface TopoNode {
  id: string;
  kind: NodeKind;
  /** Kubernetes kind or process kind shown in the inspector. */
  k8sKind: string;
  /** Object name as it appears in the manifest (code style). */
  objectName: string;
  label: string;
  /** One line under the label, e.g. `0–12 pods · 4 slots`. */
  detail: string;
  role: Role;
  region: string | null;
  grid: { x: number; z: number };
  replicas?: { min: number; max: number; initial: number };
  slotsPerPod?: number;
  slotsSource?: string;
  trigger: string;
  manifestRef: string;
  used: boolean;
  unusedNote?: string;
  labelSide?: 'front' | 'back';
  env?: ReadonlyArray<readonly [string, string]>;
  /** `app` label used by telemetry-bridge pod roles. */
  liveApp?: string;
  facts?: readonly string[];
}

export interface TopoEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  label: string;
  /** Orthogonal waypoints between the two block centres. */
  via?: ReadonlyArray<readonly [number, number]>;
  /** Fraction along the drawn polyline where the protocol label sits. */
  labelAt?: number;
  /** Put the label on the other side: -Z of a horizontal segment, -X of a vertical one. */
  labelFlip?: boolean;
}

export interface TopoRegion {
  id: string;
  kind: RegionKind;
  label: string;
  parent: string | null;
}

// ---------------------------------------------------------------------------------------
// Simulation parameters (all from manifests / service code)
// ---------------------------------------------------------------------------------------

export interface PodTiming {
  /** Scheduling. */
  pendingSec: number;
  /** Container start + first successful readiness/startup probe (+ model load). */
  creatingSec: number;
  /** preStop hook / drain before the pod is gone. */
  terminatingSec: number;
}

export interface ClientParams {
  thinkSec: number;
  timeoutSec: number;
  tokens: number;
  source: string;
}

export interface VllmParams {
  node: string;
  maxBatch: number;
  baseTtftMs: number;
  tokenIntervalMs: number;
  prefillPerRunningMs: number;
  timing: PodTiming;
}

export interface ApiParams {
  node: string;
  maxInflight: number;
  semaphoreTimeoutSec: number;
  timing: PodTiming;
}

export interface WorkerParams {
  node: string;
  concurrency: number;
  ragLookupMs: number;
  timing: PodTiming;
}

export interface HpaBehaviour {
  syncSec: number;
  tolerance: number;
  scaleDownStabilizationSec: number;
  /** Max pods removed per minute after stabilization (undefined = no extra policy). */
  scaleDownPodsPerMin?: number;
  /** `percent100`: only the 100%/15s policy (stage 04). Default HPA: max(100%, 4 pods) per 15s. */
  scaleUpPolicy?: 'percent100';
}

export type ScalerParams =
  | {
      type: 'hpa-cpu';
      target: string;
      controller: string;
      metricsSource: string;
      cpuTargetPct: number;
      behaviour: HpaBehaviour;
    }
  | {
      type: 'keda-http';
      target: string;
      scaler: string;
      operator: string;
      targetConcurrency: number;
      scaledownPeriodSec: number;
      behaviour: HpaBehaviour;
    }
  | {
      type: 'keda-redis';
      target: string;
      scaler: string;
      operator: string;
      stream: string;
      lagCount: number;
      pelCount: number;
      pollingSec: number;
      cooldownSec: number;
      behaviour: HpaBehaviour;
    }
  | {
      type: 'keda-prom';
      target: string;
      scaler: string;
      operator: string;
      prometheus: string;
      waitingThreshold: number;
      kvThreshold: number;
      pollingSec: number;
      scrapeSec: number;
      cron?: { tz: string; startHour: number; endHour: number; weekdays: readonly number[]; desired: number };
      behaviour: HpaBehaviour;
    };

export type FlowParams =
  | { type: 'direct'; entry: string; interceptor?: string; api: ApiParams; vllm: VllmParams }
  | {
      type: 'queue';
      edge: string;
      stream: string;
      pubsub: string;
      worker: WorkerParams;
      vllm: VllmParams;
      sideStores?: { cache: string; memory: string; archive: string };
      pause?: { node: string; replicas: number; timing: PodTiming };
    };

export interface StageTopology {
  stage: StageNumber;
  tab: string;
  title: string;
  summary: string;
  manifest: string;
  regions: readonly TopoRegion[];
  nodes: readonly TopoNode[];
  edges: readonly TopoEdge[];
  flow: FlowParams;
  scalers: readonly ScalerParams[];
  /** Node shown in the inspector when nothing is selected. */
  defaultFocus: string;
  /** Legacy `focus` ids from the previous visualizer. */
  legacyFocus: Readonly<Record<string, string>>;
}

// ---------------------------------------------------------------------------------------
// Manifest paths
// ---------------------------------------------------------------------------------------

const M1 = 'stages/01-naive-hpa/manifests.yaml';
const M2 = 'stages/02-keda-http-scale-to-zero/manifests.yaml';
const M3 = 'stages/03-decoupled-queue-ws/manifests.yaml';
const M4 = 'stages/04-vllm-prometheus-pause/manifests.yaml';
const M5 = 'stages/05-production-guardrails/manifests.yaml';
const INFRA = 'stages/00-infra/namespace-redis-prometheus.yaml';
const MEM = 'stages/00-infra/memory-storage.yaml';
const MAKE_KEDA = 'Makefile (install-keda: helm keda 2.21.1)';
const MAKE_HTTP = 'Makefile (install-keda: helm keda-add-ons-http 0.16.0)';
const MAKE_MS = 'Makefile (install-keda: helm metrics-server)';
const LOADGEN = 'cmd/loadgen/main.go';
const TARGET = ' (target topology, stage-03 values)';

// ---------------------------------------------------------------------------------------
// Numbers (source in the trailing comment)
// ---------------------------------------------------------------------------------------

export const CLIENT: ClientParams = {
  thinkSec: 0.25, // cmd/loadgen/main.go  -think default 250ms
  timeoutSec: 25, // cmd/loadgen/main.go  http.Client Timeout 25s
  tokens: 28, // cmd/loadgen/main.go  max_tokens 28
  source: LOADGEN,
};

/** HPA defaults that every stage inherits unless the manifest overrides them. */
const HPA_DEFAULT: HpaBehaviour = {
  syncSec: 15, // kube-controller-manager --horizontal-pod-autoscaler-sync-period default
  tolerance: 0.1, // HPA default tolerance
  scaleDownStabilizationSec: 300, // HPA default scaleDown stabilizationWindowSeconds
};

const VLLM_DEFAULTS = {
  baseTtftMs: 350, // cmd/mock-vllm/main.go BASE_TTFT_MS default
  tokenIntervalMs: 45, // cmd/mock-vllm/main.go TOKEN_INTERVAL_MS default
  prefillPerRunningMs: 90, // cmd/mock-vllm/main.go prefill += (running-1)*90ms
};

const T_API: PodTiming = { pendingSec: 1, creatingSec: 1 + 3, terminatingSec: 5 }; // readiness period 3s, preStop sleep 5
const T_VLLM: PodTiming = { pendingSec: 1, creatingSec: 1 + 3, terminatingSec: 5 }; // readiness period 3s, preStop sleep 5
const T_VLLM_S4: PodTiming = { pendingSec: 1, creatingSec: 1 + 5 + 2, terminatingSec: 5 }; // M4 MODEL_LOAD_DELAY_SEC 5 + startupProbe period 2
const T_VLLM_S5: PodTiming = { pendingSec: 1, creatingSec: 1 + 2, terminatingSec: 5 }; // M5 startupProbe period 2, no model load delay
const T_WORKER: PodTiming = { pendingSec: 1, creatingSec: 1 + 5, terminatingSec: 3 }; // M3 readiness period 5, drains in-flight jobs
const T_FIXED: PodTiming = { pendingSec: 1, creatingSec: 1 + 3, terminatingSec: 5 }; // fixed-size Deployments, readiness period 3s
const T_PAUSE: PodTiming = { pendingSec: 1, creatingSec: 1, terminatingSec: 1 }; // registry.k8s.io/pause

const WORKER_S3: WorkerParams = {
  node: 'rag-worker',
  concurrency: 4, // M3 WORKER_CONCURRENCY "4"
  ragLookupMs: 180, // cmd/rag-worker/main.go RAG_LOOKUP_MS default 180
  timing: T_WORKER,
};

const REDIS_SCALER_S3 = {
  type: 'keda-redis' as const,
  target: 'rag-worker',
  scaler: 'redis-scaler',
  operator: 'keda-operator',
  stream: 'redis-stream',
  lagCount: 4, // M3 lagCount "4"
  pelCount: 3, // M3 pendingEntriesCount "3"
  pollingSec: 5, // M3 pollingInterval 5
  cooldownSec: 90, // M3 cooldownPeriod 90
  behaviour: HPA_DEFAULT,
};

export const FIXED_TIMING = T_FIXED;

// ---------------------------------------------------------------------------------------
// Layout grid: columns along X (left → right), rows along Z (front → back)
// ---------------------------------------------------------------------------------------

const X_USERS = -4.4;
const X_A = 2.2;
const X_B = 8.8;
const X_C = 15.4;
const X_D = 22.0;
const Z_DATA = 0;
const Z_FRONT = -8.3;
const Z_BACK = 5.2;
const Z_CONTROL = 6.4;
/** Stage 05 has a back row of edge stores, so its control band sits further back. */
const Z_CONTROL_S5 = 12.2;
/** Vertical lanes in the gaps between column labels. */
const LANE_AB = 7.05;
const LANE_BC = 13.35;
/** Stages 04–05: Prometheus sits beside mock-vllm, outside the GPU pool, in the namespace. */
const X_PROM = X_D + 6.4;
/** Stages 04–05 control lanes: stream lag up to the scaler, scale down to the workers (Floci sits between). */
const LANE_XINFO = 10.7;
const LANE_SCALE_WORKER = X_C + 0.2;
/** Horizontal lane between the data-row labels and the front row. */
const Z_LANE_FRONT = -7.15;

// ---------------------------------------------------------------------------------------
// Shared node factories
// ---------------------------------------------------------------------------------------

function usersNode(): TopoNode {
  return {
    id: 'users',
    kind: 'external',
    k8sKind: 'Load generator',
    objectName: 'loadgen',
    label: 'Users',
    detail: 'loadgen · closed loop',
    role: 'external',
    region: null,
    grid: { x: X_USERS, z: Z_DATA },
    trigger: 'Users slider, Burst, Drain and Auto waves',
    manifestRef: LOADGEN,
    used: true,
    env: [
      ['-think', '250ms'],
      ['timeout', '25s'],
      ['max_tokens', '28'],
    ],
    facts: ['Each user sends one prompt, waits for the full answer, thinks 250 ms, repeats.'],
  };
}

function redisIdle(region: string): TopoNode {
  return {
    id: 'redis',
    kind: 'store',
    k8sKind: 'Deployment',
    objectName: 'redis',
    label: 'Redis',
    detail: 'Deployment redis',
    role: 'data',
    region,
    grid: { x: X_B, z: Z_FRONT },
    trigger: 'none (1 replica)',
    manifestRef: INFRA,
    used: false,
    unusedNote: 'not used',
  };
}

function prometheusNode(region: string, used: boolean, x = X_D, z = Z_FRONT): TopoNode {
  return {
    id: 'prometheus',
    kind: 'monitor',
    k8sKind: 'Deployment',
    objectName: 'prometheus',
    label: 'Prometheus',
    detail: 'scrape every 5 s',
    role: 'data',
    region,
    grid: { x, z },
    trigger: 'none (1 replica)',
    manifestRef: INFRA,
    used,
    unusedNote: used ? undefined : 'not used for scaling',
    env: [['scrape_interval', '5s']],
  };
}

function vllmNode(opts: {
  stage: StageNumber;
  manifest: string;
  region: string;
  replicas: { min: number; max: number; initial: number };
  maxBatch: number;
  baseTtftMs: number;
  tokenIntervalMs: number;
  trigger: string;
  detail: string;
  extraEnv?: ReadonlyArray<readonly [string, string]>;
  extraFacts?: readonly string[];
}): TopoNode {
  return {
    id: 'mock-vllm',
    kind: 'deployment',
    k8sKind: 'Deployment',
    objectName: 'mock-vllm',
    label: 'mock-vllm',
    detail: opts.detail,
    role: 'model',
    region: opts.region,
    grid: { x: opts.stage <= 2 ? X_C : X_D, z: Z_DATA },
    replicas: opts.replicas,
    slotsPerPod: opts.maxBatch,
    slotsSource: 'MAX_CONCURRENT_BATCH',
    trigger: opts.trigger,
    manifestRef: opts.manifest,
    used: true,
    liveApp: 'mock-vllm',
    env: [
      ['MAX_CONCURRENT_BATCH', String(opts.maxBatch)],
      ['BASE_TTFT_MS', String(opts.baseTtftMs)],
      ['TOKEN_INTERVAL_MS', String(opts.tokenIntervalMs)],
      ...(opts.extraEnv ?? []),
    ],
    facts: [
      'Requests beyond the batch wait in the vLLM scheduler queue (vllm:num_requests_waiting).',
      ...(opts.extraFacts ?? []),
    ],
  };
}

function controlRegions(label: string): TopoRegion[] {
  return [
    { id: 'cluster', kind: 'cluster', label: 'kind cluster keda-chatbot-lab', parent: null },
    { id: 'control', kind: 'control', label, parent: 'cluster' },
    { id: 'ns', kind: 'namespace', label: 'namespace chatbot-lab', parent: 'cluster' },
  ];
}

// ---------------------------------------------------------------------------------------
// Stage 01: naive CPU HPA
// ---------------------------------------------------------------------------------------

const STAGE_1: StageTopology = {
  stage: 1,
  tab: '01 CPU HPA',
  title: 'Stage 01 · Naive CPU HPA',
  summary:
    'An HPA scales chatbot-api on CPU, but the pods spend their time waiting on the model, so CPU stays low and nothing scales.',
  manifest: M1,
  regions: [...controlRegions('control plane · kube-system'), { id: 'pool', kind: 'pool', label: 'worker nodes', parent: 'ns' }],
  nodes: [
    usersNode(),
    {
      id: 'svc-entry',
      kind: 'service',
      k8sKind: 'Service (NodePort)',
      objectName: 'chatbot-entry',
      label: 'chatbot-entry',
      detail: 'NodePort 30080',
      role: 'ingress',
      region: 'pool',
      grid: { x: X_A, z: Z_DATA },
      trigger: 'none (kube-proxy routing)',
      manifestRef: M1,
      used: true,
    },
    {
      id: 'chatbot-api',
      kind: 'deployment',
      k8sKind: 'Deployment',
      objectName: 'chatbot-api',
      label: 'chatbot-api',
      detail: '1–8 pods · 6 slots',
      role: 'compute',
      region: 'pool',
      grid: { x: X_B, z: Z_DATA },
      replicas: { min: 1, max: 8, initial: 1 }, // M1 HPA minReplicas 1, maxReplicas 8
      slotsPerPod: 6, // M1 MAX_INFLIGHT "6"
      slotsSource: 'MAX_INFLIGHT',
      trigger: 'HPA on CPU, averageUtilization 50%',
      manifestRef: M1,
      used: true,
      liveApp: 'chatbot-api',
      env: [['MAX_INFLIGHT', '6']],
      facts: ['A request waits up to 8 s for a free slot, then gets 504 (cmd/chatbot-api/main.go).'],
    },
    vllmNode({
      stage: 1,
      manifest: M1,
      region: 'pool',
      replicas: { min: 1, max: 1, initial: 1 }, // M1 replicas: 1
      maxBatch: 4, // M1 MAX_CONCURRENT_BATCH "4"
      baseTtftMs: 450, // M1 BASE_TTFT_MS "450"
      tokenIntervalMs: VLLM_DEFAULTS.tokenIntervalMs,
      trigger: 'none (fixed replicas: 1)',
      detail: '1 pod · 4 slots',
    }),
    redisIdle('pool'),
    prometheusNode('pool', false, X_C),
    {
      id: 'metrics-server',
      kind: 'controller',
      k8sKind: 'Deployment (kube-system)',
      objectName: 'metrics-server',
      label: 'metrics-server',
      detail: 'pod CPU from kubelet',
      role: 'control',
      region: 'control',
      grid: { x: X_A, z: Z_CONTROL },
      labelSide: 'back',
      trigger: 'none',
      manifestRef: MAKE_MS,
      used: true,
    },
    {
      id: 'hpa',
      kind: 'controller',
      k8sKind: 'HorizontalPodAutoscaler',
      objectName: 'chatbot-api-naive-hpa',
      label: 'HPA',
      detail: 'CPU 50% · 1–8 pods',
      role: 'control',
      region: 'control',
      grid: { x: X_B, z: Z_CONTROL },
      labelSide: 'back',
      trigger: 'resource cpu, Utilization 50%',
      manifestRef: M1,
      used: true,
      facts: ['Syncs every 15 s. Scale-down waits out a 300 s stabilization window (HPA defaults).'],
    },
  ],
  edges: [
    { id: 'e-users-svc', from: 'users', to: 'svc-entry', kind: 'data', label: 'HTTP' },
    { id: 'e-svc-api', from: 'svc-entry', to: 'chatbot-api', kind: 'data', label: 'HTTP' },
    { id: 'e-api-vllm', from: 'chatbot-api', to: 'mock-vllm', kind: 'data', label: 'HTTP' },
    {
      id: 'e-api-ms',
      from: 'chatbot-api',
      to: 'metrics-server',
      kind: 'metric',
      label: 'pod CPU',
      via: [
        [X_B - 0.6, Z_DATA],
        [X_B - 0.6, 3.6],
        [X_A, 3.6],
      ],
      labelAt: 0.55,
    },
    { id: 'e-ms-hpa', from: 'metrics-server', to: 'hpa', kind: 'metric', label: 'metrics API' },
    {
      id: 'e-hpa-api',
      from: 'hpa',
      to: 'chatbot-api',
      kind: 'control',
      label: 'scale',
      via: [
        [X_B + 0.6, Z_CONTROL],
        [X_B + 0.6, Z_DATA],
      ],
    },
  ],
  flow: {
    type: 'direct',
    entry: 'svc-entry',
    api: { node: 'chatbot-api', maxInflight: 6, semaphoreTimeoutSec: 8, timing: T_API },
    vllm: {
      node: 'mock-vllm',
      maxBatch: 4,
      baseTtftMs: 450,
      tokenIntervalMs: VLLM_DEFAULTS.tokenIntervalMs,
      prefillPerRunningMs: VLLM_DEFAULTS.prefillPerRunningMs,
      timing: T_VLLM,
    },
  },
  scalers: [
    {
      type: 'hpa-cpu',
      target: 'chatbot-api',
      controller: 'hpa',
      metricsSource: 'metrics-server',
      cpuTargetPct: 50, // M1 averageUtilization 50
      behaviour: HPA_DEFAULT,
    },
  ],
  defaultFocus: 'chatbot-api',
  legacyFocus: {
    'users-edge': 'users',
    'gateway-queue': 'svc-entry',
    'autoscaler-brain': 'hpa',
    'worker-pods': 'chatbot-api',
    'llm-engine': 'mock-vllm',
  },
};

// ---------------------------------------------------------------------------------------
// Stage 02: KEDA HTTP add-on, scale to zero
// ---------------------------------------------------------------------------------------

const STAGE_2: StageTopology = {
  stage: 2,
  tab: '02 HTTP scale-to-zero',
  title: 'Stage 02 · KEDA HTTP scale-to-zero',
  summary:
    'The KEDA HTTP add-on scales chatbot-api on in-flight requests, down to zero, while its interceptor holds requests during a cold start.',
  manifest: M2,
  regions: [
    ...controlRegions('control plane · keda'),
    { id: 'ns-keda', kind: 'namespace', label: 'namespace keda', parent: 'cluster' },
    { id: 'pool', kind: 'pool', label: 'worker nodes', parent: 'ns' },
  ],
  nodes: [
    usersNode(),
    {
      id: 'interceptor',
      kind: 'proxy',
      k8sKind: 'Deployment (namespace keda)',
      objectName: 'keda-add-ons-http-interceptor',
      label: 'HTTP interceptor',
      detail: 'buffers cold starts',
      role: 'ingress',
      region: 'ns-keda',
      grid: { x: X_A, z: Z_DATA },
      trigger: 'none (installed by the add-on)',
      manifestRef: `${M2} · ${MAKE_HTTP}`,
      used: true,
      facts: [
        'Reached through Service chatbot-http-interceptor-entry (NodePort 30080).',
        'Holds requests while chatbot-api has no ready pod.',
      ],
    },
    {
      id: 'chatbot-api',
      kind: 'deployment',
      k8sKind: 'Deployment',
      objectName: 'chatbot-api',
      label: 'chatbot-api',
      detail: '0–10 pods · 8 slots',
      role: 'compute',
      region: 'pool',
      grid: { x: X_B, z: Z_DATA },
      replicas: { min: 0, max: 10, initial: 0 }, // M2 HTTPScaledObject replicas min 0, max 10
      slotsPerPod: 8, // M2 MAX_INFLIGHT "8"
      slotsSource: 'MAX_INFLIGHT',
      trigger: 'HTTPScaledObject, concurrency targetValue 4 per pod',
      manifestRef: M2,
      used: true,
      liveApp: 'chatbot-api',
      env: [
        ['MAX_INFLIGHT', '8'],
        ['scaledownPeriod', '60'],
      ],
      facts: ['A request waits up to 8 s for a free slot, then gets 504 (cmd/chatbot-api/main.go).'],
    },
    vllmNode({
      stage: 2,
      manifest: M2,
      region: 'pool',
      replicas: { min: 2, max: 2, initial: 2 }, // M2 replicas: 2
      maxBatch: 6, // M2 MAX_CONCURRENT_BATCH "6"
      baseTtftMs: VLLM_DEFAULTS.baseTtftMs,
      tokenIntervalMs: VLLM_DEFAULTS.tokenIntervalMs,
      trigger: 'none (fixed replicas: 2)',
      detail: '2 pods · 6 slots',
    }),
    redisIdle('pool'),
    prometheusNode('pool', false, X_C),
    {
      id: 'http-scaler',
      kind: 'controller',
      k8sKind: 'Deployment (namespace keda)',
      objectName: 'keda-add-ons-http-external-scaler',
      label: 'HTTP scaler',
      detail: 'in-flight counts',
      role: 'control',
      region: 'control',
      grid: { x: X_A, z: Z_CONTROL },
      labelSide: 'back',
      trigger: 'none',
      manifestRef: MAKE_HTTP,
      used: true,
    },
    {
      id: 'keda-operator',
      kind: 'controller',
      k8sKind: 'Deployment (namespace keda)',
      objectName: 'keda-operator',
      label: 'KEDA operator',
      detail: 'chatbot-api 0 ↔ 10',
      role: 'control',
      region: 'control',
      grid: { x: X_B, z: Z_CONTROL },
      labelSide: 'back',
      trigger: 'HTTPScaledObject chatbot-api-http-scaler',
      manifestRef: `${M2} · ${MAKE_KEDA}`,
      used: true,
      facts: ['Activates 0 → 1 as soon as a request arrives; returns to 0 after 60 s without requests.'],
    },
  ],
  edges: [
    { id: 'e-users-int', from: 'users', to: 'interceptor', kind: 'data', label: 'HTTP' },
    { id: 'e-int-api', from: 'interceptor', to: 'chatbot-api', kind: 'data', label: 'HTTP' },
    { id: 'e-api-vllm', from: 'chatbot-api', to: 'mock-vllm', kind: 'data', label: 'HTTP' },
    { id: 'e-int-scaler', from: 'interceptor', to: 'http-scaler', kind: 'metric', label: 'in-flight count' },
    { id: 'e-scaler-op', from: 'http-scaler', to: 'keda-operator', kind: 'metric', label: 'gRPC' },
    { id: 'e-op-api', from: 'keda-operator', to: 'chatbot-api', kind: 'control', label: 'scale' },
  ],
  flow: {
    type: 'direct',
    entry: 'interceptor',
    interceptor: 'interceptor',
    api: { node: 'chatbot-api', maxInflight: 8, semaphoreTimeoutSec: 8, timing: T_API },
    vllm: {
      node: 'mock-vllm',
      maxBatch: 6,
      baseTtftMs: VLLM_DEFAULTS.baseTtftMs,
      tokenIntervalMs: VLLM_DEFAULTS.tokenIntervalMs,
      prefillPerRunningMs: VLLM_DEFAULTS.prefillPerRunningMs,
      timing: T_VLLM,
    },
  },
  scalers: [
    {
      type: 'keda-http',
      target: 'chatbot-api',
      scaler: 'http-scaler',
      operator: 'keda-operator',
      targetConcurrency: 4, // M2 scalingMetric.concurrency.targetValue 4
      scaledownPeriodSec: 60, // M2 scaledownPeriod 60
      behaviour: HPA_DEFAULT,
    },
  ],
  defaultFocus: 'interceptor',
  legacyFocus: {
    'users-edge': 'users',
    'gateway-queue': 'interceptor',
    'autoscaler-brain': 'keda-operator',
    'worker-pods': 'chatbot-api',
    'llm-engine': 'mock-vllm',
  },
};

// ---------------------------------------------------------------------------------------
// Stages 03–05 share the queue path
// ---------------------------------------------------------------------------------------

function streamNode(region: string, manifest: string): TopoNode {
  return {
    id: 'redis-stream',
    kind: 'stream',
    k8sKind: 'Redis Stream (in Deployment redis)',
    objectName: 'chat:jobs',
    label: 'Redis Stream',
    detail: 'stream chat:jobs',
    role: 'data',
    region,
    grid: { x: X_B, z: Z_DATA },
    trigger: 'none (1 replica)',
    manifestRef: `${manifest} · ${INFRA}`,
    used: true,
    env: [
      ['REDIS_STREAM', 'chat:jobs'],
      ['REDIS_GROUP', 'rag-workers'],
    ],
    facts: ['Lag: entries no worker has read yet.', 'PEL: entries a worker has read and not yet acknowledged.'],
  };
}

function pubsubNode(region: string, manifest: string): TopoNode {
  return {
    id: 'redis-pubsub',
    kind: 'pubsub',
    k8sKind: 'Redis Pub/Sub (in Deployment redis)',
    objectName: 'chat:resp:<job>',
    label: 'Redis Pub/Sub',
    detail: 'chat:resp:<job>',
    role: 'data',
    region,
    grid: { x: X_B, z: Z_FRONT },
    trigger: 'none (1 replica)',
    manifestRef: `${manifest} · ${INFRA}`,
    used: true,
    facts: ['Workers PUBLISH tokens; the edge holds the SSE stream and PSUBSCRIBEs to chat:resp:*.'],
  };
}

function workerNode(region: string, manifestRef: string): TopoNode {
  return {
    id: 'rag-worker',
    kind: 'deployment',
    k8sKind: 'Deployment',
    objectName: 'rag-worker',
    label: 'rag-worker',
    detail: '0–12 pods · 4 slots',
    role: 'compute',
    region,
    grid: { x: X_C, z: Z_DATA },
    replicas: { min: 0, max: 12, initial: 0 }, // M3 ScaledObject minReplicaCount 0, maxReplicaCount 12
    slotsPerPod: WORKER_S3.concurrency,
    slotsSource: 'WORKER_CONCURRENCY',
    trigger: 'KEDA redis-streams: lagCount 4, pendingEntriesCount 3',
    manifestRef,
    used: true,
    liveApp: 'rag-worker',
    env: [
      ['WORKER_CONCURRENCY', '4'],
      ['RAG_LOOKUP_MS', '180'],
    ],
    facts: ['A worker slot is held for the RAG lookup and the whole model call.'],
  };
}

function redisScalerNode(manifestRef: string, z: number): TopoNode {
  return {
    id: 'redis-scaler',
    kind: 'controller',
    k8sKind: 'ScaledObject (redis-streams)',
    objectName: 'rag-worker-redis-scaler',
    label: 'redis-streams',
    detail: 'KEDA · lag 4 · PEL 3',
    role: 'control',
    region: 'control',
    grid: { x: X_B, z },
    labelSide: 'back',
    trigger: 'lagCount 4, activationLagCount 0, pendingEntriesCount 3',
    manifestRef,
    used: true,
    env: [
      ['pollingInterval', '5'],
      ['cooldownPeriod', '90'],
    ],
    facts: ['Desired pods = the larger of lag ÷ 4 and PEL ÷ 3.'],
  };
}

function kedaOperatorNode(detail: string, manifestRef: string, z: number): TopoNode {
  return {
    id: 'keda-operator',
    kind: 'controller',
    k8sKind: 'Deployment (namespace keda)',
    objectName: 'keda-operator',
    label: 'KEDA operator',
    detail,
    role: 'control',
    region: 'control',
    grid: { x: X_C, z },
    labelSide: 'back',
    trigger: 'ScaledObjects in chatbot-lab',
    manifestRef,
    used: true,
    facts: ['Drives an HPA per ScaledObject; the HPA syncs every 15 s.'],
  };
}

function gatewayNode(region: string, manifestRef: string): TopoNode {
  return {
    id: 'ws-gateway',
    kind: 'deployment',
    k8sKind: 'Deployment',
    objectName: 'ws-gateway',
    label: 'ws-gateway',
    detail: '2 pods · PDB min 1',
    role: 'ingress',
    region,
    grid: { x: X_A, z: Z_DATA },
    replicas: { min: 2, max: 2, initial: 2 }, // M3 replicas: 2, PDB minAvailable 1
    trigger: 'none (fixed replicas: 2, PodDisruptionBudget minAvailable 1)',
    manifestRef,
    used: true,
    liveApp: 'ws-gateway',
    facts: ['Holds each SSE session open and hands the prompt to the stream with XADD.'],
  };
}

function pauseNode(): TopoNode {
  return {
    id: 'pause-pods',
    kind: 'deployment',
    k8sKind: 'Deployment (PriorityClass -10)',
    objectName: 'cluster-overprovisioner',
    label: 'pause pods',
    detail: '2 pods · priority -10',
    role: 'compute',
    region: 'pool-cpu',
    grid: { x: X_C, z: Z_FRONT },
    replicas: { min: 2, max: 2, initial: 2 }, // M4 replicas: 2
    trigger: 'none: preempted by higher-priority pods',
    manifestRef: M4,
    used: true,
    liveApp: 'cluster-overprovisioner',
    facts: ['Each new worker pod preempts a pause pod instead of waiting; the pause pod reschedules when a worker leaves.'],
  };
}

function queueEdges(edgeId: string): TopoEdge[] {
  return [
    {
      id: 'e-users-edge',
      from: 'users',
      to: edgeId,
      kind: 'data',
      label: 'HTTP POST',
      via: [
        [X_USERS, 0.45],
        [X_A, 0.45],
      ],
    },
    {
      id: 'e-edge-users',
      from: edgeId,
      to: 'users',
      kind: 'data',
      label: 'SSE',
      labelAt: 0.22,
      via: [
        [X_A, -0.45],
        [X_USERS, -0.45],
      ],
    },
    { id: 'e-edge-stream', from: edgeId, to: 'redis-stream', kind: 'data', label: 'XADD' },
    { id: 'e-stream-worker', from: 'redis-stream', to: 'rag-worker', kind: 'data', label: 'XREADGROUP' },
    { id: 'e-worker-vllm', from: 'rag-worker', to: 'mock-vllm', kind: 'data', label: 'HTTP' },
    {
      id: 'e-worker-pubsub',
      from: 'rag-worker',
      to: 'redis-pubsub',
      kind: 'data',
      label: 'PUBLISH',
      labelFlip: true,
      via: [
        [X_C, -0.6],
        [LANE_BC, -0.6],
        [LANE_BC, Z_FRONT],
      ],
      labelAt: 0.5,
    },
    {
      id: 'e-pubsub-edge',
      from: 'redis-pubsub',
      to: edgeId,
      kind: 'data',
      label: 'PSUBSCRIBE',
      labelFlip: true,
      via: [
        [X_B, Z_LANE_FRONT],
        [LANE_AB, Z_LANE_FRONT],
        [LANE_AB, -0.55],
        [X_A, -0.55],
      ],
      labelAt: 0.33,
    },
  ];
}

const STAGE_3: StageTopology = {
  stage: 3,
  tab: '03 Queue + workers',
  title: 'Stage 03 · WS gateway, Redis Streams, worker fleet',
  summary:
    'A fixed ws-gateway hands every chat to a Redis Stream, and KEDA scales the rag-worker fleet on stream lag and unacknowledged entries.',
  manifest: M3,
  regions: [...controlRegions('control plane · keda'), { id: 'pool', kind: 'pool', label: 'worker nodes', parent: 'ns' }],
  nodes: [
    usersNode(),
    gatewayNode('pool', M3),
    streamNode('pool', M3),
    workerNode('pool', M3),
    vllmNode({
      stage: 3,
      manifest: M3,
      region: 'pool',
      replicas: { min: 2, max: 2, initial: 2 }, // M3 replicas: 2
      maxBatch: 6, // M3 MAX_CONCURRENT_BATCH "6"
      baseTtftMs: VLLM_DEFAULTS.baseTtftMs,
      tokenIntervalMs: VLLM_DEFAULTS.tokenIntervalMs,
      trigger: 'none (fixed replicas: 2)',
      detail: '2 pods · 6 slots',
    }),
    pubsubNode('pool', M3),
    prometheusNode('pool', false),
    redisScalerNode(M3, Z_CONTROL),
    kedaOperatorNode('rag-worker 0 ↔ 12', `${M3} · ${MAKE_KEDA}`, Z_CONTROL),
  ],
  edges: [
    ...queueEdges('ws-gateway'),
    { id: 'e-stream-scaler', from: 'redis-stream', to: 'redis-scaler', kind: 'metric', label: 'XINFO lag, PEL' },
    { id: 'e-scaler-op', from: 'redis-scaler', to: 'keda-operator', kind: 'metric', label: 'metrics' },
    { id: 'e-op-worker', from: 'keda-operator', to: 'rag-worker', kind: 'control', label: 'scale' },
  ],
  flow: {
    type: 'queue',
    edge: 'ws-gateway',
    stream: 'redis-stream',
    pubsub: 'redis-pubsub',
    worker: WORKER_S3,
    vllm: {
      node: 'mock-vllm',
      maxBatch: 6,
      baseTtftMs: VLLM_DEFAULTS.baseTtftMs,
      tokenIntervalMs: VLLM_DEFAULTS.tokenIntervalMs,
      prefillPerRunningMs: VLLM_DEFAULTS.prefillPerRunningMs,
      timing: T_VLLM,
    },
  },
  scalers: [REDIS_SCALER_S3],
  defaultFocus: 'redis-stream',
  legacyFocus: {
    'users-edge': 'users',
    'gateway-queue': 'redis-stream',
    'autoscaler-brain': 'keda-operator',
    'worker-pods': 'rag-worker',
    'llm-engine': 'mock-vllm',
  },
};

/** Control-path edges shared by stages 04 and 05. */
function modelControlEdges(zc: number): TopoEdge[] {
  // Stage 05: the lag lane turns before the back-row store labels instead of climbing past them.
  const turn = Math.min(zc - 1.3, Z_BACK + 2.8);
  return [
    {
      id: 'e-stream-scaler',
      from: 'redis-stream',
      to: 'redis-scaler',
      kind: 'metric',
      label: 'XINFO lag, PEL',
      via: [
        [X_B, 0.5],
        [LANE_XINFO, 0.5],
        [LANE_XINFO, turn],
        [X_B + 0.6, turn],
        [X_B + 0.6, zc],
      ],
      labelAt: 0.55,
    },
    { id: 'e-scaler-op', from: 'redis-scaler', to: 'keda-operator', kind: 'metric', label: 'metrics' },
    {
      id: 'e-op-worker',
      from: 'keda-operator',
      to: 'rag-worker',
      kind: 'control',
      label: 'scale',
      via: [
        [LANE_SCALE_WORKER, zc],
        [LANE_SCALE_WORKER, Z_DATA],
      ],
    },
    {
      id: 'e-op-vllm',
      from: 'keda-operator',
      to: 'mock-vllm',
      kind: 'control',
      label: 'scale',
      via: [
        [X_C + 1.0, zc],
        [X_C + 1.0, zc - 1.6],
        [X_D - 0.6, zc - 1.6],
        [X_D - 0.6, Z_DATA],
      ],
      labelAt: 0.72,
    },
    {
      id: 'e-vllm-prom',
      from: 'mock-vllm',
      to: 'prometheus',
      kind: 'metric',
      label: 'scrape',
    },
    { id: 'e-prom-scaler', from: 'prometheus', to: 'prom-scaler', kind: 'metric', label: 'PromQL', via: [[X_PROM, zc]], labelAt: 0.4 },
    { id: 'e-prom-op', from: 'prom-scaler', to: 'keda-operator', kind: 'metric', label: 'metrics' },
  ];
}

const STAGE_4: StageTopology = {
  stage: 4,
  tab: '04 vLLM metrics',
  title: 'Stage 04 · vLLM metrics, cron floor, pause pods',
  summary:
    'mock-vllm moves to the GPU pool and scales on its own waiting queue and KV-cache from Prometheus, with a cron floor and pause pods holding CPU headroom.',
  manifest: M4,
  regions: [
    ...controlRegions('control plane · keda'),
    { id: 'pool-cpu', kind: 'pool', label: 'pool cpu-general', parent: 'ns' },
    { id: 'pool-gpu', kind: 'pool', label: 'pool gpu-simulated', parent: 'ns' },
  ],
  nodes: [
    usersNode(),
    gatewayNode('pool-cpu', M3 + TARGET),
    streamNode('pool-cpu', M3 + TARGET),
    workerNode('pool-cpu', M3 + TARGET),
    vllmNode({
      stage: 4,
      manifest: M4,
      region: 'pool-gpu',
      replicas: { min: 1, max: 6, initial: 2 }, // M4 minReplicaCount 1, maxReplicaCount 6; cron desiredReplicas 2
      maxBatch: 6, // M4 MAX_CONCURRENT_BATCH "6"
      baseTtftMs: 250, // M4 BASE_TTFT_MS "250"
      tokenIntervalMs: 25, // M4 TOKEN_INTERVAL_MS "25"
      trigger: 'KEDA prometheus: waiting 4 per pod, KV-cache 0.75; cron 2 pods 08–19 Mon–Fri',
      detail: '1–6 pods · 6 slots',
      extraEnv: [['MODEL_LOAD_DELAY_SEC', '5']],
      extraFacts: ['Pinned to nodeSelector workload: gpu-simulated.'],
    }),
    pubsubNode('pool-cpu', M3 + TARGET),
    pauseNode(),
    prometheusNode('ns', true, X_PROM, Z_DATA),
    redisScalerNode(M3 + TARGET, Z_CONTROL),
    kedaOperatorNode('workers and mock-vllm', `${M4} · ${MAKE_KEDA}`, Z_CONTROL),
    {
      id: 'prom-scaler',
      kind: 'controller',
      k8sKind: 'ScaledObject (prometheus + cron)',
      objectName: 'mock-vllm-prometheus-scaler',
      label: 'KEDA prometheus + cron',
      detail: 'waiting 4 · KV 0.75 · cron 2',
      role: 'control',
      region: 'control',
      grid: { x: X_D, z: Z_CONTROL },
      labelSide: 'back',
      trigger: 'sum(vllm_num_requests_waiting) AverageValue 4; avg(kv_cache_usage) Value 0.75; cron 0 8–19 Mon–Fri → 2',
      manifestRef: M4,
      used: true,
      env: [
        ['pollingInterval', '10'],
        ['scaleDown window', '300s, 1 pod/60s'],
      ],
      facts: ['Cron window is evaluated against the real clock in Asia/Ho_Chi_Minh.'],
    },
  ],
  edges: [...queueEdges('ws-gateway'), ...modelControlEdges(Z_CONTROL)],
  flow: {
    type: 'queue',
    edge: 'ws-gateway',
    stream: 'redis-stream',
    pubsub: 'redis-pubsub',
    worker: WORKER_S3,
    vllm: {
      node: 'mock-vllm',
      maxBatch: 6,
      baseTtftMs: 250,
      tokenIntervalMs: 25,
      prefillPerRunningMs: VLLM_DEFAULTS.prefillPerRunningMs,
      timing: T_VLLM_S4,
    },
    pause: { node: 'pause-pods', replicas: 2, timing: T_PAUSE },
  },
  scalers: [
    REDIS_SCALER_S3,
    {
      type: 'keda-prom',
      target: 'mock-vllm',
      scaler: 'prom-scaler',
      operator: 'keda-operator',
      prometheus: 'prometheus',
      waitingThreshold: 4, // M4 threshold "4"
      kvThreshold: 0.75, // M4 threshold "0.75"
      pollingSec: 10, // M4 pollingInterval 10
      scrapeSec: 5, // INFRA scrape_interval 5s
      cron: { tz: 'Asia/Ho_Chi_Minh', startHour: 8, endHour: 19, weekdays: [1, 2, 3, 4, 5], desired: 2 }, // M4 cron
      behaviour: {
        syncSec: 15,
        tolerance: 0.1,
        scaleDownStabilizationSec: 300, // M4 scaleDown stabilizationWindowSeconds 300
        scaleDownPodsPerMin: 1, // M4 scaleDown policy Pods 1 / 60s
        scaleUpPolicy: 'percent100', // M4 scaleUp policy Percent 100 / 15s
      },
    },
  ],
  defaultFocus: 'mock-vllm',
  legacyFocus: {
    'users-edge': 'users',
    'gateway-queue': 'redis-stream',
    'autoscaler-brain': 'keda-operator',
    'worker-pods': 'rag-worker',
    'llm-engine': 'mock-vllm',
  },
};

// ---------------------------------------------------------------------------------------
// Stage 05: production edge
// ---------------------------------------------------------------------------------------

const STAGE_5: StageTopology = {
  stage: 5,
  tab: '05 Production edge',
  title: 'Stage 05 · Production edge',
  summary:
    'chatbot-api becomes the edge: HMAC auth, guardrails, semantic cache and a token bucket in front of the same queue, worker fleet and model fleet.',
  manifest: M5,
  regions: [
    ...controlRegions('control plane · keda'),
    { id: 'pool-cpu', kind: 'pool', label: 'pool cpu-general', parent: 'ns' },
    { id: 'pool-gpu', kind: 'pool', label: 'pool gpu-simulated', parent: 'ns' },
  ],
  nodes: [
    usersNode(),
    {
      id: 'chatbot-api',
      kind: 'deployment',
      k8sKind: 'Deployment',
      objectName: 'chatbot-api',
      label: 'chatbot-api',
      detail: 'edge · queue mode',
      role: 'ingress',
      region: 'pool-cpu',
      grid: { x: X_A, z: Z_DATA },
      replicas: { min: 2, max: 2, initial: 2 }, // M5 replicas: 2, PDB minAvailable 1
      trigger: 'none (fixed replicas: 2, PodDisruptionBudget minAvailable 1)',
      manifestRef: M5,
      used: true,
      liveApp: 'chatbot-api',
      env: [
        ['ENABLE_GUARDRAILS', 'true'],
        ['ENABLE_SSE_DEFAULT', 'true'],
        ['TOKEN_BUCKET_CAPACITY', '240'],
        ['TOKEN_BUCKET_REFILL', '35'],
        ['MAX_INFLIGHT', '40'],
      ],
      facts: [
        'Runs HMAC auth, prompt-injection and PII guardrails, semantic cache and token bucket before queueing.',
        'Guardrail, cache and rate-limit outcomes are not modelled in simulation.',
      ],
    },
    streamNode('pool-cpu', M3 + TARGET),
    workerNode('pool-cpu', M3 + TARGET),
    vllmNode({
      stage: 5,
      manifest: M5,
      region: 'pool-gpu',
      replicas: { min: 3, max: 8, initial: 3 }, // M5 minReplicaCount 3, maxReplicaCount 8 (PDB minAvailable 2)
      maxBatch: 6, // M5 MAX_CONCURRENT_BATCH "6"
      baseTtftMs: 250, // M5 BASE_TTFT_MS "250"
      tokenIntervalMs: 25, // M5 TOKEN_INTERVAL_MS "25"
      trigger: 'KEDA prometheus: waiting 2 per pod, KV-cache 0.75',
      detail: '3–8 pods · 6 slots',
      extraFacts: ['PodDisruptionBudget mock-vllm-pdb keeps at least 2 pods available.'],
    }),
    pubsubNode('pool-cpu', M3 + TARGET),
    pauseNode(),
    {
      id: 'redis-kv',
      kind: 'store',
      k8sKind: 'Redis keys (in Deployment redis)',
      objectName: 'redis',
      label: 'Redis / Valkey',
      detail: 'cache · rate limit',
      role: 'data',
      region: 'ns',
      grid: { x: 1.0, z: Z_BACK },
      labelSide: 'back',
      trigger: 'none (1 replica)',
      manifestRef: `${M5} · ${INFRA}`,
      used: true,
      facts: ['Semantic cache, token-bucket counters, idempotency keys and session state.'],
    },
    {
      id: 'postgres',
      kind: 'store',
      k8sKind: 'Deployment',
      objectName: 'postgres',
      label: 'Postgres pgvector',
      detail: 'memory recall',
      role: 'data',
      region: 'ns',
      grid: { x: 6.8, z: Z_BACK },
      labelSide: 'back',
      trigger: 'none (1 replica)',
      manifestRef: MEM,
      used: true,
      facts: ['Recalls the user’s long-term memories before the prompt is queued.'],
    },
    {
      id: 'floci',
      kind: 'store',
      k8sKind: 'Deployment',
      objectName: 'floci',
      label: 'Floci',
      detail: 'S3 + DynamoDB',
      role: 'data',
      region: 'ns',
      grid: { x: (LANE_XINFO + LANE_SCALE_WORKER) / 2, z: Z_BACK },
      labelSide: 'back',
      trigger: 'none (1 replica)',
      manifestRef: MEM,
      used: true,
      facts: ['Turns and personas are archived after the answer, off the request path.'],
    },
    prometheusNode('ns', true, X_PROM, Z_DATA),
    redisScalerNode(M3 + TARGET, Z_CONTROL_S5),
    kedaOperatorNode('workers and mock-vllm', `${M5} · ${MAKE_KEDA}`, Z_CONTROL_S5),
    {
      id: 'prom-scaler',
      kind: 'controller',
      k8sKind: 'ScaledObject (prometheus)',
      objectName: 'mock-vllm-prod-scaler',
      label: 'KEDA prometheus',
      detail: 'waiting 2 · KV 0.75',
      role: 'control',
      region: 'control',
      grid: { x: X_D, z: Z_CONTROL_S5 },
      labelSide: 'back',
      trigger: 'sum(vllm_num_requests_waiting) AverageValue 2; avg(kv_cache_usage) Value 0.75',
      manifestRef: M5,
      used: true,
      env: [
        ['pollingInterval', '5'],
        ['scaleDown window', '300s'],
      ],
    },
  ],
  edges: [
    ...queueEdges('chatbot-api'),
    {
      id: 'e-edge-kv',
      from: 'chatbot-api',
      to: 'redis-kv',
      kind: 'data',
      label: 'GET / SET',
      labelAt: 0.8,
      via: [
        [1.0, Z_DATA],
        [1.0, Z_BACK],
      ],
    },
    {
      id: 'e-edge-pg',
      from: 'chatbot-api',
      to: 'postgres',
      kind: 'data',
      label: 'recall',
      via: [
        [3.3, Z_DATA],
        [3.3, 3.4],
        [6.8, 3.4],
      ],
      labelAt: 0.5,
    },
    {
      id: 'e-edge-floci',
      from: 'chatbot-api',
      to: 'floci',
      kind: 'data',
      label: 'archive',
      via: [
        [3.9, Z_DATA],
        [3.9, 2.7],
        [(LANE_XINFO + LANE_SCALE_WORKER) / 2, 2.7],
      ],
      labelAt: 0.8,
    },
    ...modelControlEdges(Z_CONTROL_S5),
  ],
  flow: {
    type: 'queue',
    edge: 'chatbot-api',
    stream: 'redis-stream',
    pubsub: 'redis-pubsub',
    worker: WORKER_S3,
    vllm: {
      node: 'mock-vllm',
      maxBatch: 6,
      baseTtftMs: 250,
      tokenIntervalMs: 25,
      prefillPerRunningMs: VLLM_DEFAULTS.prefillPerRunningMs,
      timing: T_VLLM_S5,
    },
    sideStores: { cache: 'redis-kv', memory: 'postgres', archive: 'floci' },
    pause: { node: 'pause-pods', replicas: 2, timing: T_PAUSE },
  },
  scalers: [
    REDIS_SCALER_S3,
    {
      type: 'keda-prom',
      target: 'mock-vllm',
      scaler: 'prom-scaler',
      operator: 'keda-operator',
      prometheus: 'prometheus',
      waitingThreshold: 2, // M5 threshold "2"
      kvThreshold: 0.75, // M5 threshold "0.75"
      pollingSec: 5, // M5 pollingInterval 5
      scrapeSec: 5, // INFRA scrape_interval 5s
      behaviour: {
        syncSec: 15,
        tolerance: 0.1,
        scaleDownStabilizationSec: 300, // M5 scaleDown stabilizationWindowSeconds 300
      },
    },
  ],
  defaultFocus: 'chatbot-api',
  legacyFocus: {
    'users-edge': 'chatbot-api',
    'gateway-queue': 'redis-stream',
    'autoscaler-brain': 'keda-operator',
    'worker-pods': 'rag-worker',
    'llm-engine': 'mock-vllm',
  },
};

export const TOPOLOGY: Readonly<Record<StageNumber, StageTopology>> = {
  1: STAGE_1,
  2: STAGE_2,
  3: STAGE_3,
  4: STAGE_4,
  5: STAGE_5,
};

/** Resolve a `focus` URL value (new id or legacy id) to a node id of the stage. */
export function resolveFocus(stage: StageNumber, focus: string | null): string | null {
  if (!focus) return null;
  const topo = TOPOLOGY[stage];
  if (topo.nodes.some((n) => n.id === focus)) return focus;
  return topo.legacyFocus[focus] ?? null;
}

/** Human-readable replica range, e.g. `0–12`, `2 (fixed)`. */
export function replicaRange(node: TopoNode): string | null {
  const r = node.replicas;
  if (!r) return null;
  return r.min === r.max ? `${r.min} (fixed)` : `${r.min}–${r.max}`;
}
