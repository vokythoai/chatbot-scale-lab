import type {
  ChatbotSimSnapshot,
  ConduitId,
  LiveTelemetryPayload,
  PodInstance,
  SimLogEntry,
  StageNumber,
} from './types';

function safeNum(v: unknown, fallback = 0, min = 0, max = 1e9): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(max, Math.max(min, n));
}

function mapPodPhase(phase: string): PodInstance['phase'] {
  if (phase === 'Pending' || phase === 'ContainerCreating' || phase === 'Running' || phase === 'Terminating') {
    return phase;
  }
  return 'Terminating';
}

export class LiveTelemetryClient {
  private endpoint = 'http://localhost:8090/api/telemetry';
  private connected = false;
  private payload: LiveTelemetryPayload | null = null;
  private timer: number | null = null;
  private abortCtrl: AbortController | null = null;
  private gen = 0;

  public onStageDetected?: (stage: StageNumber) => void;

  public getEndpoint(): string {
    return this.endpoint;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public start(endpoint?: string): void {
    if (endpoint) this.endpoint = endpoint;
    this.stop();
    const gen = ++this.gen;
    this.schedule(gen, 0);
  }

  public stop(): void {
    this.gen++;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.connected = false;
    this.payload = null;
  }

  private schedule(gen: number, delayMs: number): void {
    if (gen !== this.gen) return;
    this.timer = window.setTimeout(() => {
      void this.pollOnce(gen);
    }, delayMs);
  }

  private async pollOnce(gen: number): Promise<void> {
    if (gen !== this.gen) return;
    if (document.hidden) {
      this.schedule(gen, 1500);
      return;
    }
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const timeoutId = window.setTimeout(() => ctrl.abort(), 1600);

    try {
      const res = await fetch(this.endpoint, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as LiveTelemetryPayload;
      if (gen !== this.gen) return;
      this.payload = data;
      this.connected = Boolean(data.connected);
      if (Number.isInteger(data.activeStage) && data.activeStage >= 1 && data.activeStage <= 5) {
        this.onStageDetected?.(data.activeStage as StageNumber);
      }
    } catch {
      if (gen === this.gen) this.connected = false;
    } finally {
      window.clearTimeout(timeoutId);
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
      this.schedule(gen, 1400);
    }
  }

  public buildSnapshot(
    simTime: number,
    stage: StageNumber,
    logs: SimLogEntry[],
    emitPulse: (conduit: ConduitId, reverse?: boolean, intensity?: number) => void,
    shouldPulse: boolean,
  ): ChatbotSimSnapshot {
    if (!this.payload || !this.connected) {
      return {
        simTime,
        stage,
        mode: 'live',
        liveConnected: false,
        liveEndpoint: this.endpoint,
        paused: false,
        autoWaves: false,
        waveLabel: 'DISCONNECTED',
        concurrentUsers: 0,
        effectiveDemand: 0,
        cpuUtilPerc: 0,
        p99TtftMs: 0,
        timeoutRatePerc: 0,
        guardrailsActive: stage === 5,
        semanticCacheHitRate: 0,
        blockedPerSec: 0,
        rateLimitedPerSec: 0,
        costPer1MTokensUsd: 0,
        gatewayReplicas: 0,
        interceptorBuffered: 0,
        queueDepth: 0,
        scalerModeLabel: 'BRIDGE OFFLINE',
        scalerStatus: 'IDLE_ZERO',
        pollProgress: 0,
        cooldownProgress: 0,
        cronPrewarmActive: false,
        desiredPods: 0,
        maxPods: 10,
        pods: [],
        runningPods: 0,
        pendingPods: 0,
        pausePodsSeated: 0,
        pausePodsPreempted: 0,
        nodeWarmingProgress: 0,
        vllmReplicas: 0,
        vllmRunningBatch: 0,
        vllmWaitingQueue: 0,
        vllmKvCachePerc: 0,
        gpuUtilIllusionPerc: 0,
        logs,
      };
    }

    const lp = this.payload;
    const rawPods = Array.isArray(lp.pods) ? lp.pods : [];
    const gwCount = rawPods.filter((p) => p.role === 'ws-gateway').length;
    const apiCount = rawPods.filter((p) => p.role === 'chatbot-api').length;
    const workerPods = rawPods.filter((p) => p.role !== 'ws-gateway');

    const pods: PodInstance[] = workerPods.slice(0, 10).map((p, idx) => ({
      id: String(p.name ?? `pod-${idx}`),
      slotIndex: idx,
      phase: mapPodPhase(String(p.phase ?? '')),
      phaseProgress: p.phase === 'Running' ? 1 : 0.5,
      role: String(p.role ?? '').includes('vllm') ? 'vllm' : String(p.role ?? '').includes('worker') ? 'worker' : 'chatbot',
    }));

    const vllmRunning = safeNum(lp.vllmRunning, 0, 0, 1000);
    const vllmWaiting = safeNum(lp.vllmWaiting, 0, 0, 10000);
    const queueDepth = safeNum(lp.queueDepth, 0, 0, 10000);
    const inflight = safeNum(lp.inflightUsers, 0, 0, 10000);
    const vllmKvCache = safeNum(lp.vllmKvCache, 0, 0, 1);
    const vllmTtftMs = safeNum(lp.vllmTtftMs, 0, 0, 60000);
    const avgCpu = safeNum(lp.avgPodCpuPerc, 0, 0, 100);
    const cacheHitRate = safeNum(lp.cacheHitRate, 0, 0, 1);
    const blocked = safeNum(lp.blockedCount, 0, 0, 1e6);
    const rateLim = safeNum(lp.rateLimitCount, 0, 0, 1e6);
    const pauseActive = safeNum(lp.pausePodsActive, 0, 0, 20);
    const pausePending = safeNum(lp.pausePodsPending, 0, 0, 20);
    const liveUsers = Math.round(Math.max(inflight, vllmRunning * 4 + vllmWaiting * 2 + queueDepth));

    if (shouldPulse) {
      if (liveUsers > 0) {
        emitPulse('users-to-gateway', false, 1.05);
        emitPulse('gateway-to-workers', false, 0.95);
        emitPulse('workers-to-llm', false, 0.95);
        emitPulse('stream-feedback', false, 0.85);
      }
      if (stage >= 2) emitPulse('scaler-to-source', false, 0.85);
      if (stage >= 4) emitPulse('llm-to-scaler', false, 0.9);
    }

    return {
      simTime,
      stage,
      mode: 'live',
      liveConnected: true,
      liveEndpoint: this.endpoint,
      paused: false,
      autoWaves: false,
      waveLabel: `LIVE (${lp.namespace ?? 'chatbot-lab'})`,
      concurrentUsers: liveUsers,
      effectiveDemand: liveUsers,
      cpuUtilPerc: avgCpu,
      p99TtftMs: vllmTtftMs,
      timeoutRatePerc: 0,
      guardrailsActive: stage === 5,
      semanticCacheHitRate: cacheHitRate,
      blockedPerSec: blocked,
      rateLimitedPerSec: rateLim,
      costPer1MTokensUsd: stage === 5 ? 0.44 : stage === 4 ? 0.72 : 1.1,
      gatewayReplicas: stage === 5 ? (apiCount || gwCount) : stage >= 3 ? gwCount : pods.length,
      interceptorBuffered: 0,
      queueDepth: Math.round(queueDepth),
      scalerModeLabel: stage === 1 ? 'CPU HPA (50%)' : 'KEDA LIVE',
      scalerStatus: pods.length === 0 ? 'IDLE_ZERO' : 'STEADY',
      pollProgress: (simTime % 2) / 2,
      cooldownProgress: 0,
      cronPrewarmActive: stage >= 4,
      desiredPods: Math.max(safeNum(lp.desiredReplicas, 0, 0, 100), pods.length),
      maxPods: 10,
      pods,
      runningPods: pods.filter((p) => p.phase === 'Running').length,
      pendingPods: pods.filter((p) => p.phase === 'Pending').length,
      pausePodsSeated: Math.round(pauseActive),
      pausePodsPreempted: Math.round(pausePending),
      nodeWarmingProgress: pausePending > 0 ? (simTime % 3) / 3 : 0,
      vllmReplicas: Math.max(0, pods.filter((p) => p.role === 'vllm').length),
      vllmRunningBatch: Math.round(vllmRunning),
      vllmWaitingQueue: Math.round(vllmWaiting),
      vllmKvCachePerc: vllmKvCache,
      gpuUtilIllusionPerc: vllmRunning > 0 ? 93 : 5,
      logs,
    };
  }
}
