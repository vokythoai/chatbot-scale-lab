import { LiveTelemetryClient } from './LiveTelemetryClient';
import type {
  ChatbotSimSnapshot,
  ConduitId,
  DataSourceMode,
  FlowPulseEvent,
  PodInstance,
  SimLogEntry,
  StageNumber,
} from './types';

export class ChatbotScaleEngine {
  private stage: StageNumber = 1;
  private mode: DataSourceMode = 'simulation';
  private readonly liveClient = new LiveTelemetryClient();
  public onLiveStageChange?: (stage: StageNumber) => void;

  private simTime = 0;
  private paused = false;
  private autoWaves = true;
  private manualUsers = 90;
  private spikeBoost = 0;

  private queueDepth = 0;
  private interceptorBuffered = 0;
  private desiredPods = 1;
  private maxPods = 10;
  private pods: PodInstance[] = [];
  private pausePodsSeated = 0;
  private pausePodsPreempted = 0;
  private nodeWarming = 0;

  private pollTimer = 0;
  private cooldownTimer = 0;
  private cooldownDuration = 12;
  private cronPrewarmActive = false;

  private vllmReplicas = 1;
  private vllmWaiting = 0;
  private vllmRunning = 0;
  private vllmKvCache = 0.14;
  private p99TtftMs = 420;
  private timeoutRatePerc = 0;
  private cpuUtilPerc = 11;

  private cacheHitRate = 0;
  private blockedPerSec = 0;
  private rateLimitedPerSec = 0;
  private costPer1MTokens = 1.8;

  private pulseSeq = 0;
  private logSeq = 0;
  private pendingPulses: FlowPulseEvent[] = [];
  private logs: SimLogEntry[] = [];
  private podCounter = 0;
  private pulseThrottle = 0;

  constructor() {
    this.liveClient.onStageDetected = (next) => {
      if (this.mode === 'live' && next !== this.stage) {
        this.stage = next;
        this.onLiveStageChange?.(next);
      }
    };
    this.setStage(1);
  }

  public getStage(): StageNumber {
    return this.stage;
  }

  public setStage(next: StageNumber): void {
    this.stage = next;
    this.queueDepth = 0;
    this.interceptorBuffered = 0;
    this.spikeBoost = 0;
    this.vllmWaiting = 0;
    this.vllmRunning = 0;
    this.cooldownTimer = 0;
    this.nodeWarming = 0;
    this.pods = [];
    this.logs = [];

    if (next === 1) {
      this.desiredPods = 1;
      this.vllmReplicas = 1;
      this.pausePodsSeated = 0;
      this.pausePodsPreempted = 0;
      this.cronPrewarmActive = false;
      this.spawnInitialPods(1, 'chatbot');
      this.pushLog('HPA', 'Stage 01: HPA watches CPU >= 50%. Chatbot is I/O-bound.');
    } else if (next === 2) {
      this.desiredPods = 0;
      this.vllmReplicas = 2;
      this.pausePodsSeated = 0;
      this.pausePodsPreempted = 0;
      this.cronPrewarmActive = false;
      this.cooldownDuration = 10;
      this.pushLog('KEDA', 'Stage 02: KEDA HTTP Add-on active (min=0, concurrency target=4).');
    } else if (next === 3) {
      this.desiredPods = 1;
      this.vllmReplicas = 2;
      this.pausePodsSeated = 0;
      this.pausePodsPreempted = 0;
      this.cronPrewarmActive = false;
      this.cooldownDuration = 14;
      this.spawnInitialPods(1, 'worker');
      this.pushLog('QUEUE', 'Stage 03: WS Gateway pinned (min=2, PDB); KEDA scales Redis Streams workers.');
    } else if (next === 4) {
      this.desiredPods = 2;
      this.vllmReplicas = 2;
      this.pausePodsSeated = 2;
      this.pausePodsPreempted = 0;
      this.cronPrewarmActive = true;
      this.cooldownDuration = 24;
      this.spawnInitialPods(2, 'vllm');
      this.pushLog('VLLM', 'Stage 04: KEDA Prometheus (vllm:num_requests_waiting) + Cron + CPU Pause Pods.');
    } else {
      this.desiredPods = 2;
      this.vllmReplicas = 2;
      this.pausePodsSeated = 2;
      this.pausePodsPreempted = 0;
      this.cronPrewarmActive = true;
      this.cooldownDuration = 24;
      this.spawnInitialPods(2, 'vllm');
      this.pushLog('GUARD', 'Stage 05: HTTP SSE + Rate Limit + Semantic Cache + 3-Tier Memory enabled.');
    }
  }

  public setMode(mode: DataSourceMode, endpoint?: string): void {
    this.mode = mode;
    if (mode === 'live') {
      this.liveClient.start(endpoint);
      this.pushLog('KEDA', `Switched to LIVE K8S mode -> ${this.liveClient.getEndpoint()}`);
    } else {
      this.liveClient.stop();
      this.pushLog('KEDA', 'Switched to interactive browser SIMULATION mode');
    }
  }

  public dispose(): void {
    this.liveClient.stop();
  }

  public setPaused(p: boolean): void {
    this.paused = p;
  }

  public setAutoWaves(enabled: boolean): void {
    this.autoWaves = enabled;
  }

  public setManualUsers(users: number): void {
    this.manualUsers = Math.max(0, Math.min(400, users));
  }

  public triggerTrafficSpike(): void {
    this.spikeBoost = 190;
    this.pushLog('TRAFFIC', '⚡ Sudden burst: +190 concurrent chatbot users arrived!');
    this.emitPulse('users-to-gateway', false, 1.35);
    if (this.stage >= 4 && this.pausePodsSeated > 0) {
      this.pausePodsSeated--;
      this.pausePodsPreempted++;
      this.nodeWarming = 0.05;
      this.pushLog('NODE', 'Pause Pod (Priority -10) evicted -> real pod scheduled instantly!');
    }
  }

  public drainTraffic(): void {
    this.autoWaves = false;
    this.manualUsers = 0;
    this.spikeBoost = 0;
    this.pushLog('TRAFFIC', 'Traffic dropped to 0 users — observing cooldown / scale-to-zero.');
  }

  public drainPulses(): FlowPulseEvent[] {
    const copy = this.pendingPulses;
    this.pendingPulses = [];
    return copy;
  }

  private emitPulse(conduit: ConduitId, reverse = false, intensity = 1): void {
    this.pendingPulses.push({ id: ++this.pulseSeq, conduit, reverse, intensity });
  }

  private pushLog(actor: SimLogEntry['actor'], message: string): void {
    this.logs.unshift({ id: ++this.logSeq, time: this.simTime, actor, message });
    if (this.logs.length > 18) this.logs.length = 18;
  }

  private spawnInitialPods(count: number, role: PodInstance['role']): void {
    for (let i = 0; i < count; i++) {
      this.pods.push({ id: `pod-${++this.podCounter}`, slotIndex: i, phase: 'Running', phaseProgress: 1, role });
    }
  }

  private computeWaveUsers(): { users: number; label: string } {
    if (!this.autoWaves) {
      return { users: Math.round(this.manualUsers + this.spikeBoost), label: 'MANUAL' };
    }
    const cycle = this.simTime % 36;
    let base = 0;
    let label = 'OFF-PEAK';
    if (cycle < 6) {
      base = this.stage === 2 ? 0 : 18;
    } else if (cycle < 14) {
      base = 25 + ((cycle - 6) / 8) * 125;
      label = 'MORNING RAMP';
    } else if (cycle < 24) {
      base = 165 + Math.sin(cycle * 1.4) * 35;
      label = 'PEAK BURST';
    } else if (cycle < 31) {
      base = Math.max(10, 140 - ((cycle - 24) / 7) * 130);
      label = 'COOLDOWN DRAIN';
    } else {
      base = this.stage === 2 ? 0 : 12;
      label = 'QUIET WINDOW';
    }
    return { users: Math.round(base + this.spikeBoost), label };
  }

  public step(dt: number): ChatbotSimSnapshot {
    const clampedDt = Math.min(dt, 0.1);
    if (this.mode === 'live') {
      this.simTime += clampedDt;
      this.pulseThrottle += clampedDt;
      const shouldPulse = this.pulseThrottle >= 0.55;
      if (shouldPulse) this.pulseThrottle = 0;
      return this.liveClient.buildSnapshot(
        this.simTime,
        this.stage,
        this.logs,
        (c, rev, inten) => this.emitPulse(c, rev, inten),
        shouldPulse,
      );
    }

    if (this.paused) {
      return this.buildSimSnapshot(this.computeWaveUsers().users, 'PAUSED');
    }

    this.simTime += clampedDt;
    this.spikeBoost = Math.max(0, this.spikeBoost - clampedDt * 24);
    const { users, label } = this.computeWaveUsers();
    const effectiveDemand = this.applyEdgeGuardrails(users);

    this.updateQueueAndLlmPhysics(clampedDt, effectiveDemand);
    this.pollTimer += clampedDt;
    if (this.pollTimer >= 2.2) {
      this.pollTimer = 0;
      this.runAutoscalerTick(effectiveDemand);
    }
    if (this.pausePodsPreempted > 0) {
      this.nodeWarming += clampedDt * 0.16;
      if (this.nodeWarming >= 1) {
        this.nodeWarming = 0;
        this.pausePodsPreempted--;
        this.pausePodsSeated++;
        this.pushLog('NODE', 'New worker node ready -> Pause Pod buffer restored.');
      }
    }

    this.reconcilePods(clampedDt);
    this.emitSimFlowPulses(clampedDt, users, effectiveDemand);
    return this.buildSimSnapshot(users, label);
  }

  private applyEdgeGuardrails(users: number): number {
    if (this.stage === 5 && users > 0) {
      this.cacheHitRate = 0.34 + 0.05 * Math.sin(this.simTime * 0.7);
      this.blockedPerSec = Math.round(users * 0.06);
      this.rateLimitedPerSec = users > 130 ? Math.round((users - 130) * 0.25) : 0;
      return Math.max(0, users * (1 - this.cacheHitRate) - this.blockedPerSec - this.rateLimitedPerSec);
    }
    this.cacheHitRate = 0;
    this.blockedPerSec = 0;
    this.rateLimitedPerSec = 0;
    return users;
  }

  private updateQueueAndLlmPhysics(dt: number, effectiveDemand: number): void {
    const runningPods = this.pods.filter((p) => p.phase === 'Running').length;
    const perPodCapacity = this.stage === 1 ? 18 : this.stage >= 4 ? 28 : 24;
    const totalCapacity = Math.max(0, runningPods * perPodCapacity);

    if (this.stage === 1) {
      this.queueDepth = Math.max(0, effectiveDemand - totalCapacity);
      this.interceptorBuffered = 0;
      this.cpuUtilPerc = 8 + Math.min(8, (effectiveDemand / 180) * 7);
      this.timeoutRatePerc = effectiveDemand > totalCapacity ? Math.min(82, ((effectiveDemand - totalCapacity) / Math.max(1, effectiveDemand)) * 95) : 0;
    } else if (this.stage === 2) {
      this.interceptorBuffered = runningPods === 0 && effectiveDemand > 0 ? Math.min(60, effectiveDemand) : Math.max(0, effectiveDemand - totalCapacity) * 0.4;
      this.queueDepth = Math.round(this.interceptorBuffered);
      this.cpuUtilPerc = runningPods > 0 ? 11 + Math.min(10, (effectiveDemand / Math.max(1, totalCapacity)) * 8) : 0;
      this.timeoutRatePerc = runningPods === 0 && effectiveDemand > 40 ? 14 : 1.5;
    } else {
      const inflow = effectiveDemand * 0.45;
      const drain = totalCapacity * 0.55;
      this.queueDepth = Math.max(0, Math.min(180, this.queueDepth + (inflow - drain) * dt * 1.4));
      this.interceptorBuffered = 0;
      this.cpuUtilPerc = runningPods > 0 ? 14 + Math.min(18, (effectiveDemand / Math.max(1, totalCapacity)) * 14) : 2;
      this.timeoutRatePerc = this.queueDepth > 110 ? 6 : 0.3;
    }

    const llmCapacity = this.vllmReplicas * 45;
    this.vllmRunning = Math.min(this.vllmReplicas * 4, Math.ceil(effectiveDemand / 18));
    this.vllmWaiting = Math.max(0, Math.round((effectiveDemand - llmCapacity * 0.55) / 14));
    const targetKv =
      this.vllmRunning === 0
        ? 0.08
        : Math.min(0.98, 0.16 + (this.vllmRunning / Math.max(1, this.vllmReplicas * 4)) * 0.65 + this.vllmWaiting * 0.028);
    this.vllmKvCache += (targetKv - this.vllmKvCache) * Math.min(1, dt * 2.5);

    const targetTtft =
      this.stage === 1
        ? 450 + this.queueDepth * 62
        : 340 + this.vllmWaiting * 115 + (this.stage === 2 && runningPods === 0 && effectiveDemand > 0 ? 1600 : 0);
    this.p99TtftMs += (targetTtft - this.p99TtftMs) * Math.min(1, dt * 3);

    const costByStage: Record<StageNumber, number> = { 1: 2.4, 2: 1.35, 3: 1.05, 4: 0.72, 5: 0.44 };
    this.costPer1MTokens = costByStage[this.stage];
  }

  private emitSimFlowPulses(dt: number, users: number, effectiveDemand: number): void {
    const runningPods = this.pods.filter((p) => p.phase === 'Running').length;
    this.pulseThrottle += dt;
    if (this.pulseThrottle < 0.45) return;
    this.pulseThrottle = 0;
    if (users > 4) this.emitPulse('users-to-gateway', false, Math.min(1.3, 0.75 + users / 180));
    if (runningPods > 0 && effectiveDemand > 4) {
      this.emitPulse('gateway-to-workers', false, 0.95);
      this.emitPulse('workers-to-llm', false, 0.9);
      this.emitPulse('stream-feedback', false, 0.85);
    }
  }

  private runAutoscalerTick(effectiveDemand: number): void {
    if (this.stage === 1) {
      this.emitPulse('scaler-to-source', false, 0.7);
      if (this.queueDepth > 35) {
        this.pushLog('HPA', `CPU is ${this.cpuUtilPerc.toFixed(0)}% (< 50%) -> HPA refuses to scale despite ${Math.round(this.queueDepth)} saturated requests!`);
      }
      return;
    }

    this.emitPulse('scaler-to-source', false, 0.9);
    if (this.stage >= 4) this.emitPulse('llm-to-scaler', false, 0.95);

    const minPods = this.stage <= 3 ? 0 : this.cronPrewarmActive ? 2 : 1;
    let rawDesired = minPods;
    if (this.stage === 2) {
      rawDesired = effectiveDemand > 0 ? Math.min(this.maxPods, Math.max(1, Math.ceil(effectiveDemand / 22))) : 0;
    } else if (this.stage === 3) {
      rawDesired = this.queueDepth > 1 || effectiveDemand > 8 ? Math.min(this.maxPods, Math.max(1, Math.ceil((this.queueDepth + effectiveDemand * 0.4) / 22))) : 0;
    } else {
      const byWaiting = Math.ceil((this.vllmWaiting + effectiveDemand / 26) / 1.3);
      const byKv = this.vllmKvCache > 0.72 ? this.desiredPods + 1 : minPods;
      rawDesired = Math.min(this.maxPods, Math.max(minPods, byWaiting, byKv));
    }

    if (rawDesired > this.desiredPods) {
      const prev = this.desiredPods;
      this.desiredPods = rawDesired;
      if (this.stage >= 4) this.vllmReplicas = Math.max(1, Math.min(6, Math.ceil(rawDesired * 0.75)));
      this.cooldownTimer = this.cooldownDuration;
      this.emitPulse('scaler-to-pods', false, 1.25);

      if (this.stage >= 4 && rawDesired - prev >= 2 && this.pausePodsSeated > 0) {
        this.pausePodsSeated--;
        this.pausePodsPreempted++;
        this.nodeWarming = 0.05;
        this.pushLog('NODE', 'Preempted Pause Pod (-10) to avoid node provisioning cold start!');
      }
      this.pushLog('KEDA', `Scale UP ${prev} -> ${rawDesired} pods (demand=${Math.round(effectiveDemand)}, vllm_wait=${this.vllmWaiting}).`);
    } else if (rawDesired < this.desiredPods) {
      if (this.cooldownTimer > 0) {
        this.cooldownTimer = Math.max(0, this.cooldownTimer - 2.2);
      } else {
        const prev = this.desiredPods;
        const stepDown = this.stage >= 4 ? Math.max(rawDesired, this.desiredPods - 1) : rawDesired;
        this.desiredPods = stepDown;
        if (this.stage >= 4) this.vllmReplicas = Math.max(1, Math.ceil(stepDown * 0.75));
        this.emitPulse('scaler-to-pods', true, 0.9);
        this.pushLog('KEDA', `Cooldown elapsed -> graceful scale DOWN ${prev} -> ${stepDown} pods.`);
      }
    } else {
      this.cooldownTimer = Math.max(0, this.cooldownTimer - 1.1);
    }
  }

  private reconcilePods(dt: number): void {
    const role: PodInstance['role'] = this.stage <= 2 ? 'chatbot' : this.stage === 3 ? 'worker' : 'vllm';
    const activePods = this.pods.filter((p) => p.phase !== 'Terminating');

    while (activePods.length < this.desiredPods && this.pods.length < this.maxPods) {
      const usedSlots = new Set(this.pods.map((p) => p.slotIndex));
      let slot = 0;
      while (usedSlots.has(slot)) slot++;
      const fastStart = this.stage >= 4 && (this.pausePodsSeated > 0 || this.pausePodsPreempted > 0);
      const pod: PodInstance = {
        id: `pod-${++this.podCounter}`,
        slotIndex: slot,
        phase: fastStart ? 'ContainerCreating' : 'Pending',
        phaseProgress: 0,
        role,
      };
      this.pods.push(pod);
      activePods.push(pod);
    }

    if (activePods.length > this.desiredPods) {
      for (const p of activePods.slice(-(activePods.length - this.desiredPods))) {
        p.phase = 'Terminating';
        p.phaseProgress = 0;
      }
    }

    const pendingSpeed = this.stage >= 4 ? 0.55 : 0.75;
    const creatingSpeed = this.stage >= 4 ? 0.52 : 0.9;
    for (let i = this.pods.length - 1; i >= 0; i--) {
      const p = this.pods[i];
      if (p.phase === 'Pending') {
        p.phaseProgress += dt * pendingSpeed;
        if (p.phaseProgress >= 1) {
          p.phase = 'ContainerCreating';
          p.phaseProgress = 0;
        }
      } else if (p.phase === 'ContainerCreating') {
        p.phaseProgress += dt * creatingSpeed;
        if (p.phaseProgress >= 1) {
          p.phase = 'Running';
          p.phaseProgress = 1;
        }
      } else if (p.phase === 'Terminating') {
        p.phaseProgress += dt * 0.75;
        if (p.phaseProgress >= 1) this.pods.splice(i, 1);
      }
    }
  }

  private buildSimSnapshot(users: number, label: string): ChatbotSimSnapshot {
    const runningPods = this.pods.filter((p) => p.phase === 'Running').length;
    const pendingPods = this.pods.filter((p) => p.phase === 'Pending').length;

    let scalerStatus: ChatbotSimSnapshot['scalerStatus'] = 'STEADY';
    if (this.stage === 1) scalerStatus = 'BLIND_CPU';
    else if (this.desiredPods === 0 && runningPods === 0) scalerStatus = 'IDLE_ZERO';
    else if (this.desiredPods > runningPods) scalerStatus = runningPods === 0 ? 'ACTIVATING' : 'SCALING_UP';
    else if (this.cooldownTimer > 0.5) scalerStatus = 'COOLDOWN_HOLD';

    const modeLabels: Record<StageNumber, string> = {
      1: 'CPU HPA (50%)',
      2: 'KEDA HTTP Add-on',
      3: 'KEDA Redis Streams',
      4: 'KEDA Prom + Cron',
      5: 'KEDA Prom + Cron',
    };

    return {
      simTime: this.simTime,
      stage: this.stage,
      mode: this.mode,
      liveConnected: this.liveClient.isConnected(),
      liveEndpoint: this.liveClient.getEndpoint(),
      paused: this.paused,
      autoWaves: this.autoWaves,
      waveLabel: label,
      concurrentUsers: users,
      effectiveDemand: Math.round(
        this.stage === 5 ? Math.max(0, users * (1 - this.cacheHitRate) - this.blockedPerSec - this.rateLimitedPerSec) : users,
      ),
      cpuUtilPerc: this.cpuUtilPerc,
      p99TtftMs: this.p99TtftMs,
      timeoutRatePerc: this.timeoutRatePerc,
      guardrailsActive: this.stage === 5,
      semanticCacheHitRate: this.cacheHitRate,
      blockedPerSec: this.blockedPerSec,
      rateLimitedPerSec: this.rateLimitedPerSec,
      costPer1MTokensUsd: this.costPer1MTokens,
      gatewayReplicas: this.stage >= 3 ? 2 : runningPods,
      interceptorBuffered: Math.round(this.interceptorBuffered),
      queueDepth: Math.round(this.queueDepth),
      scalerModeLabel: modeLabels[this.stage],
      scalerStatus,
      pollProgress: Math.min(1, this.pollTimer / 2.2),
      cooldownProgress: this.cooldownDuration > 0 ? this.cooldownTimer / this.cooldownDuration : 0,
      cronPrewarmActive: this.cronPrewarmActive,
      desiredPods: this.desiredPods,
      maxPods: this.maxPods,
      pods: this.pods,
      runningPods,
      pendingPods,
      pausePodsSeated: this.pausePodsSeated,
      pausePodsPreempted: this.pausePodsPreempted,
      nodeWarmingProgress: this.nodeWarming,
      vllmReplicas: this.vllmReplicas,
      vllmRunningBatch: this.vllmRunning,
      vllmWaitingQueue: this.vllmWaiting,
      vllmKvCachePerc: this.vllmKvCache,
      gpuUtilIllusionPerc: this.vllmRunning > 0 ? 92 + Math.min(6, this.vllmRunning * 0.8) : 5,
      logs: this.logs,
    };
  }
}
