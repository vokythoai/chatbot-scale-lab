import type { StageTopology, TopoNode } from '../model/topology';
import { PodSet } from './PodSet';
import { emptyNodeState, type LiveTelemetryPayload, type NodeState, type PodPhase } from './types';

const NO_TIMING = { pendingSec: 1, creatingSec: 1, terminatingSec: 1 };

function num(v: unknown, max = 1e6): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : 0;
}

function phaseOf(raw: string): PodPhase {
  return raw === 'Pending' || raw === 'ContainerCreating' || raw === 'Running' || raw === 'Terminating' ? raw : 'Pending';
}

/** Maps telemetry-bridge payloads onto the stage topology. Every value shown here is measured. */
export class LiveModel {
  readonly nodes = new Map<string, NodeState>();
  private readonly pods = new Map<string, PodSet>();
  private requestTimer = 0;
  private signalTimer = 0;

  constructor(
    private readonly topo: StageTopology,
    private readonly emit: (path: number) => void,
    private readonly requestPath: number,
    private readonly responsePath: number,
    private readonly signalPaths: readonly number[],
  ) {
    for (const n of topo.nodes) {
      this.nodes.set(n.id, emptyNodeState(n.id));
      if (n.liveApp) this.pods.set(n.id, new PodSet(NO_TIMING, 0));
    }
  }

  update(dt: number, payload: LiveTelemetryPayload | null): void {
    if (!payload) {
      for (const n of this.topo.nodes) {
        const v = this.nodes.get(n.id)!;
        v.pods = [];
        v.ready = 0;
        v.desired = 0;
        v.busy = 0;
        v.capacity = 0;
        v.waiting = 0;
        v.status = 'idle';
        v.note = n.used ? 'waiting for telemetry-bridge' : n.unusedNote ?? '';
        v.facts = [];
      }
      return;
    }

    const inflight = num(payload.inflightUsers);
    const rate = Math.min(8, inflight * 0.5);
    this.requestTimer += dt * rate;
    while (this.requestTimer >= 1) {
      this.requestTimer -= 1;
      if (this.requestPath >= 0) this.emit(this.requestPath);
      if (this.responsePath >= 0) this.emit(this.responsePath);
    }
    this.signalTimer += dt;
    if (this.signalTimer >= 5) {
      this.signalTimer = 0;
      for (const p of this.signalPaths) if (p >= 0) this.emit(p);
    }

    const deployments = new Map<string, { desired: number; ready: number }>();
    for (const d of payload.deployments ?? []) deployments.set(d.name, { desired: num(d.desired, 1000), ready: num(d.ready, 1000) });

    for (const n of this.topo.nodes) this.mapNode(n, payload, deployments);
  }

  private mapNode(n: TopoNode, p: LiveTelemetryPayload, deployments: Map<string, { desired: number; ready: number }>): void {
    const v = this.nodes.get(n.id)!;
    v.facts = [];
    v.waiting = 0;
    v.waitingLabel = '';
    v.busy = 0;
    if (!n.used) {
      v.status = 'idle';
      v.note = n.unusedNote ?? '';
      return;
    }

    const set = this.pods.get(n.id);
    if (set) {
      let phases: PodPhase[];
      if (n.liveApp === 'cluster-overprovisioner') {
        const running = num(p.pausePodsActive, 50);
        const evicted = num(p.pausePodsPending, 50);
        phases = [...Array<PodPhase>(running).fill('Running'), ...Array<PodPhase>(evicted).fill('Pending')];
      } else {
        phases = (Array.isArray(p.pods) ? p.pods : []).filter((pod) => pod.role === n.liveApp).map((pod) => phaseOf(String(pod.phase)));
      }
      set.setObserved(phases);
      v.pods = set.pods;
      v.ready = set.ready();
      const dep = deployments.get(n.objectName);
      v.desired = dep ? dep.desired : set.active();
      v.capacity = n.slotsPerPod ? v.ready * n.slotsPerPod : 0;
    }

    const slots = n.slotsPerPod ?? 0;
    switch (n.id) {
      case 'users': {
        v.busy = num(p.inflightUsers);
        v.note = `${Math.round(v.busy)} in flight (measured)`;
        break;
      }
      case 'mock-vllm': {
        v.busy = Math.round(num(p.vllmRunning));
        v.waiting = Math.round(num(p.vllmWaiting));
        v.waitingLabel = 'vLLM waiting';
        v.facts = [
          ['Avg time to first token', `${Math.round(num(p.vllmTtftMs, 120000))} ms`],
          ['KV-cache usage', `${Math.round(num(p.vllmKvCache, 1) * 100)}%`],
        ];
        break;
      }
      case 'chatbot-api': {
        const api = Math.round(num(p.apiInflight ?? p.inflightUsers));
        v.busy = slots ? Math.min(api, v.capacity) : api;
        v.waiting = slots ? Math.max(0, api - v.capacity) : 0;
        v.waitingLabel = 'semaphore wait';
        v.facts = [['Avg pod CPU', `${Math.round(num(p.avgPodCpuPerc, 100))}%`]];
        if (this.topo.stage === 5) {
          v.facts.push(
            ['Semantic cache hit rate', `${Math.round(num(p.cacheHitRate, 1) * 100)}%`],
            ['Guardrail blocks', `${num(p.blockedCount).toFixed(1)}/s`],
            ['Rate limited', `${num(p.rateLimitCount).toFixed(1)}/s`],
          );
        }
        break;
      }
      case 'ws-gateway':
        v.busy = Math.round(num(p.gatewayStreams));
        break;
      case 'rag-worker':
        v.busy = Math.round(num(p.workerActiveJobs ?? p.streamPending));
        break;
      case 'redis-stream': {
        const lag = Math.round(num(p.streamLag ?? p.queueDepth));
        v.waiting = lag;
        v.waitingLabel = 'stream lag';
        v.note = p.streamPending !== undefined ? `lag ${lag} · PEL ${Math.round(num(p.streamPending))}` : `lag + PEL ${lag}`;
        break;
      }
      default:
        break;
    }
    if (set && n.slotsPerPod) set.distributeBusy(v.busy, n.slotsPerPod);

    const saturated = v.waiting > 0 && (v.capacity === 0 || v.busy >= v.capacity || n.id === 'mock-vllm');
    v.status = saturated ? 'saturated' : v.busy > 0 ? 'ok' : 'idle';
    if (set && n.id !== 'users') {
      const parts = [`${v.ready}/${v.desired} ready`];
      if (slots) parts.push(`${v.busy}/${v.capacity} busy`);
      else if (v.busy) parts.push(`${v.busy} open streams`);
      if (v.waiting) parts.push(`${v.waiting} waiting`);
      v.note = parts.join(' · ');
    } else if (n.id !== 'users' && n.id !== 'redis-stream') {
      v.note = n.role === 'control' ? 'measured state not exported' : 'running';
    }
  }
}
