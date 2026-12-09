import {
  CLIENT,
  FIXED_TIMING,
  type HpaBehaviour,
  type ScalerParams,
  type StageTopology,
  type VllmParams,
} from '../model/topology';
import { PodSet } from './PodSet';
import { emptyNodeState, type FlowPathDef, type NodeState, type NodeStatus } from './types';

// A closed-loop queueing model of the stage topology. Users send one request at a time,
// wait for the answer (or give up after the client timeout), think, repeat. Capacity of a
// component is ready pods × slots per pod; service times come from the manifest env.

const MAX_USERS = 400;
const MAX_REQ = 4096;
const FIFO_CAP = 8192;
const FAIL_HOLD_SEC = 6;

// Request phases
const P_FREE = 0;
const P_INTERCEPT = 1;
const P_API_WAIT = 2;
const P_VLLM_WAIT = 3;
const P_VLLM_RUN = 4;
const P_LAG = 5;
const P_RAG = 6;

// Held resources
const H_API = 1;
const H_WORKER = 2;

// User states
const U_OFF = 0;
const U_THINK = 1;
const U_WAIT = 2;

class Fifo {
  private readonly idx = new Int32Array(FIFO_CAP);
  private readonly gen = new Int32Array(FIFO_CAP);
  private head = 0;
  size = 0;

  push(i: number, g: number): void {
    if (this.size >= FIFO_CAP) return;
    const at = (this.head + this.size) % FIFO_CAP;
    this.idx[at] = i;
    this.gen[at] = g;
    this.size++;
  }

  /** Pops the oldest entry still valid for `phase`, or -1. */
  pop(phase: Uint8Array, gens: Int32Array, want: number): number {
    while (this.size > 0) {
      const i = this.idx[this.head];
      const g = this.gen[this.head];
      this.head = (this.head + 1) % FIFO_CAP;
      this.size--;
      if (gens[i] === g && phase[i] === want) return i;
    }
    return -1;
  }

  /** Oldest valid entry without removing it, or -1. */
  peek(phase: Uint8Array, gens: Int32Array, want: number): number {
    while (this.size > 0) {
      const i = this.idx[this.head];
      if (gens[i] === this.gen[this.head] && phase[i] === want) return i;
      this.head = (this.head + 1) % FIFO_CAP;
      this.size--;
    }
    return -1;
  }

  clear(): void {
    this.head = 0;
    this.size = 0;
  }
}

/** HPA replica recommendation with the stabilization window and rate policies. */
class HpaCore {
  private readonly recs: Array<{ t: number; d: number }> = [];
  private lastDownAt = -1e9;

  constructor(
    private readonly b: HpaBehaviour,
    readonly min: number,
    readonly max: number,
  ) {}

  decide(t: number, current: number, raw: number): number {
    const want = Math.max(this.min, Math.min(this.max, raw));
    this.recs.push({ t, d: want });
    while (this.recs.length > 0 && t - this.recs[0].t > this.b.scaleDownStabilizationSec) this.recs.shift();
    if (want > current) {
      const limit = this.b.scaleUpPolicy === 'percent100' ? Math.max(current * 2, 1) : Math.max(current * 2, current + 4);
      return Math.min(want, limit);
    }
    if (want < current) {
      let stabilized = want;
      for (const r of this.recs) stabilized = Math.max(stabilized, r.d);
      let next = Math.min(current, stabilized);
      if (next < current && this.b.scaleDownPodsPerMin !== undefined) {
        if (t - this.lastDownAt < 60) return current;
        next = Math.max(next, current - this.b.scaleDownPodsPerMin);
        this.lastDownAt = t;
      }
      return next;
    }
    return current;
  }

  /** Seconds until the stabilization window allows going below `current`, or 0. */
  heldFor(t: number, current: number): number {
    let until = 0;
    for (const r of this.recs) if (r.d >= current) until = Math.max(until, r.t + this.b.scaleDownStabilizationSec - t);
    return Math.max(0, until);
  }
}

interface ScalerRt {
  p: ScalerParams;
  hpa: HpaCore;
  nextSync: number;
  nextPoll: number;
  nextScrape: number;
  lastActive: number;
  note: string;
  facts: Array<[string, string]>;
  /** Replicas the triggers ask for (capped at max), before the scale-up rate limits a step. */
  want: number;
  signalPath: number;
  signalPath2: number;
  scalePath: number;
  scrapedWaiting: number;
  scrapedKv: number;
}

/** Short state line for a scaled component: waiting first, then rollout, then slot use. */
function podNote(v: NodeState): string {
  if (v.waiting > 0) return `${v.waiting} waiting`;
  if (v.desired === 0 && v.ready === 0) return '0 pods';
  if (v.ready !== v.desired) return `${v.ready}/${v.desired} pods ready`;
  return `${v.busy}/${v.capacity} busy`;
}

function cronActive(cron: NonNullable<Extract<ScalerParams, { type: 'keda-prom' }>['cron']>, now: Date): boolean {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: cron.tz, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd);
  return cron.weekdays.includes(day) && hour >= cron.startHour && hour < cron.endHour;
}

export class SimModel {
  readonly paths: FlowPathDef[] = [];
  readonly nodes = new Map<string, NodeState>();

  // Load
  private t = 0;
  autoWaves = true;
  manualUsers = 40;
  private burstExtra = 0;
  usersTarget = 0;

  // Users
  private readonly uState = new Uint8Array(MAX_USERS);
  private readonly uDue = new Float64Array(MAX_USERS);
  private readonly uReq = new Int32Array(MAX_USERS).fill(-1);
  private readonly uSent = new Float64Array(MAX_USERS);

  // Requests
  private readonly rPhase = new Uint8Array(MAX_REQ);
  private readonly rHold = new Uint8Array(MAX_REQ);
  private readonly rUser = new Int32Array(MAX_REQ);
  private readonly rGen = new Int32Array(MAX_REQ);
  private readonly rT = new Float64Array(MAX_REQ);
  private readonly rDue = new Float64Array(MAX_REQ);
  private readonly free = new Int32Array(MAX_REQ);
  private freeTop = 0;
  private readonly active = new Int32Array(MAX_REQ);
  private readonly activePos = new Int32Array(MAX_REQ);
  private activeN = 0;

  // Queues and counters
  private readonly qIntercept = new Fifo();
  private readonly qApi = new Fifo();
  private readonly qVllm = new Fifo();
  private readonly qLag = new Fifo();
  private interceptN = 0;
  private apiWaitN = 0;
  private apiBusy = 0;
  private vllmWaitN = 0;
  private vllmBusy = 0;
  private lagN = 0;
  private workerBusy = 0;
  private orphans = 0;

  // Pods
  private apiPods: PodSet | null = null;
  private edgePods: PodSet | null = null;
  private workerPods: PodSet | null = null;
  private pausePods: PodSet | null = null;
  private readonly vllmPods: PodSet;
  private readonly vllm: VllmParams;

  private readonly scalers: ScalerRt[] = [];
  private readonly failUntil = new Map<string, number>();
  private readonly flowSeen = new Map<string, number>();

  // Flow path ids
  private pIn = -1;
  private pAdmit = -1;
  private pToVllm = -1;
  private pResp = -1;
  private pErr = -1;
  private pDispatch = -1;
  private pReply = -1;
  private pReplyOrphan = -1;
  private pKv = -1;
  private pPg = -1;
  private pArchive = -1;

  private readonly emit: (path: number) => void;
  private viewTimer = 0;
  viewVersion = 0;

  constructor(
    private readonly topo: StageTopology,
    emit: (path: number) => void,
  ) {
    this.emit = emit;
    for (const n of topo.nodes) this.nodes.set(n.id, emptyNodeState(n.id));
    for (let i = 0; i < MAX_REQ; i++) this.free[i] = MAX_REQ - 1 - i;
    this.freeTop = MAX_REQ;

    const flow = topo.flow;
    this.vllm = flow.vllm;
    const vllmNode = topo.nodes.find((n) => n.id === flow.vllm.node);
    this.vllmPods = new PodSet(flow.vllm.timing, vllmNode?.replicas?.initial ?? 1);

    if (flow.type === 'direct') {
      const apiNode = topo.nodes.find((n) => n.id === flow.api.node);
      this.apiPods = new PodSet(flow.api.timing, apiNode?.replicas?.initial ?? 1);
      const entry = flow.interceptor ?? flow.entry;
      if (flow.interceptor) {
        this.pIn = this.path('request', ['users', entry]);
        this.pAdmit = this.path('request', [entry, flow.api.node]);
      } else {
        this.pIn = this.path('request', ['users', entry], [entry, flow.api.node]);
      }
      this.pToVllm = this.path('request', [flow.api.node, flow.vllm.node]);
      this.pResp = this.path('response', [flow.vllm.node, flow.api.node], [flow.api.node, entry], [entry, 'users']);
      this.pErr = this.path('response', [flow.api.node, entry], [entry, 'users']);
    } else {
      const edgeNode = topo.nodes.find((n) => n.id === flow.edge);
      this.edgePods = new PodSet(FIXED_TIMING, edgeNode?.replicas?.initial ?? 2);
      this.workerPods = new PodSet(flow.worker.timing, 0);
      this.pIn = this.path('request', ['users', flow.edge], [flow.edge, flow.stream]);
      this.pDispatch = this.path('request', [flow.stream, flow.worker.node]);
      this.pToVllm = this.path('request', [flow.worker.node, flow.vllm.node]);
      this.pReply = this.path(
        'response',
        [flow.vllm.node, flow.worker.node],
        [flow.worker.node, flow.pubsub],
        [flow.pubsub, flow.edge],
        [flow.edge, 'users'],
      );
      this.pReplyOrphan = this.path('response', [flow.vllm.node, flow.worker.node], [flow.worker.node, flow.pubsub]);
      if (flow.sideStores) {
        this.pKv = this.path('request', [flow.edge, flow.sideStores.cache]);
        this.pPg = this.path('request', [flow.edge, flow.sideStores.memory]);
        this.pArchive = this.path('request', [flow.edge, flow.sideStores.archive]);
      }
      if (flow.pause) {
        const pause = new PodSet(flow.pause.timing, flow.pause.replicas);
        this.pausePods = pause;
        this.workerPods.onCreate = () => pause.preemptOne();
        this.workerPods.onRemoved = () => {
          pause.backfillOne();
        };
      }
    }

    for (const p of topo.scalers) this.scalers.push(this.makeScaler(p));
    this.t = 25; // start the auto-wave cycle shortly before the ramp
  }

  // -------------------------------------------------------------------------------------
  // Path helpers
  // -------------------------------------------------------------------------------------

  private edgeIndex(from: string, to: string): { edge: number; reverse: boolean } | null {
    const edges = this.topo.edges;
    for (let i = 0; i < edges.length; i++) {
      if (edges[i].from === from && edges[i].to === to) return { edge: i, reverse: false };
    }
    for (let i = 0; i < edges.length; i++) {
      if (edges[i].from === to && edges[i].to === from) return { edge: i, reverse: true };
    }
    return null;
  }

  private path(kind: FlowPathDef['kind'], ...pairs: Array<[string, string]>): number {
    const hops: Array<{ edge: number; reverse: boolean }> = [];
    for (const [a, b] of pairs) {
      const h = this.edgeIndex(a, b);
      if (h) hops.push(h);
    }
    if (hops.length === 0) return -1;
    this.paths.push({ kind, hops });
    return this.paths.length - 1;
  }

  private fire(path: number): void {
    if (path >= 0) this.emit(path);
  }

  private makeScaler(p: ScalerParams): ScalerRt {
    const targetNode = this.topo.nodes.find((n) => n.id === p.target);
    const min = targetNode?.replicas?.min ?? 0;
    const max = targetNode?.replicas?.max ?? 1;
    const rt: ScalerRt = {
      p,
      hpa: new HpaCore(p.behaviour, Math.max(1, min), max),
      nextSync: 15,
      nextPoll: 1,
      nextScrape: 0,
      lastActive: -1e9,
      note: '',
      facts: [],
      want: 0,
      signalPath: -1,
      signalPath2: -1,
      scalePath: -1,
      scrapedWaiting: 0,
      scrapedKv: 0,
    };
    switch (p.type) {
      case 'hpa-cpu':
        rt.signalPath = this.path('signal', [p.target, p.metricsSource], [p.metricsSource, p.controller]);
        rt.scalePath = this.path('signal', [p.controller, p.target]);
        break;
      case 'keda-http':
        rt.signalPath = this.path('signal', [this.topo.flow.type === 'direct' ? this.topo.flow.interceptor ?? '' : '', p.scaler], [p.scaler, p.operator]);
        rt.scalePath = this.path('signal', [p.operator, p.target]);
        break;
      case 'keda-redis':
        rt.signalPath = this.path('signal', [p.stream, p.scaler], [p.scaler, p.operator]);
        rt.scalePath = this.path('signal', [p.operator, p.target]);
        break;
      case 'keda-prom':
        rt.signalPath = this.path('signal', [p.target, p.prometheus]);
        rt.signalPath2 = this.path('signal', [p.prometheus, p.scaler], [p.scaler, p.operator]);
        rt.scalePath = this.path('signal', [p.operator, p.target]);
        rt.nextPoll = p.pollingSec;
        break;
    }
    return rt;
  }

  // -------------------------------------------------------------------------------------
  // Load controls
  // -------------------------------------------------------------------------------------

  burst(): void {
    this.burstExtra = 100;
  }

  drain(): void {
    this.autoWaves = false;
    this.manualUsers = 0;
    this.burstExtra = 0;
  }

  private computeUsers(): number {
    let base = this.manualUsers;
    if (this.autoWaves) {
      const peak = 90;
      const c = this.t % 120;
      if (c < 15) base = 10;
      else if (c < 40) base = 10 + ((c - 15) / 25) * (peak - 10);
      else if (c < 70) base = peak + Math.sin((c - 40) * 0.5) * 6;
      else if (c < 90) base = peak - ((c - 70) / 20) * (peak - 10);
      else base = 10;
    }
    return Math.max(0, Math.min(MAX_USERS, Math.round(base + this.burstExtra)));
  }

  // -------------------------------------------------------------------------------------
  // Request bookkeeping
  // -------------------------------------------------------------------------------------

  private alloc(user: number): number {
    if (this.freeTop === 0) return -1;
    const r = this.free[--this.freeTop];
    this.rUser[r] = user;
    this.rHold[r] = 0;
    this.rPhase[r] = P_FREE;
    this.activePos[r] = this.activeN;
    this.active[this.activeN++] = r;
    return r;
  }

  private release(r: number): void {
    this.rPhase[r] = P_FREE;
    this.rGen[r]++;
    const pos = this.activePos[r];
    const last = this.active[--this.activeN];
    this.active[pos] = last;
    this.activePos[last] = pos;
    this.free[this.freeTop++] = r;
  }

  private setPhase(r: number, phase: number): void {
    this.rPhase[r] = phase;
    this.rT[r] = this.t;
  }

  private markFail(node: string): void {
    this.failUntil.set(node, this.t + FAIL_HOLD_SEC);
  }

  private markFlow(node: string): void {
    this.flowSeen.set(node, this.t);
  }

  private userDone(u: number): void {
    if (u < 0) return;
    this.uReq[u] = -1;
    this.uState[u] = U_THINK;
    this.uDue[u] = this.t + CLIENT.thinkSec;
  }

  private vllmServiceSec(): number {
    const v = this.vllm;
    const ready = Math.max(1, this.vllmPods.ready());
    const runningPerPod = Math.ceil((this.vllmBusy + 1) / ready);
    const prefill = v.baseTtftMs + (runningPerPod - 1) * v.prefillPerRunningMs + 40; // + mean of rand(80)
    const decode = CLIENT.tokens * (v.tokenIntervalMs + 10); // + mean of rand(20)
    return (prefill + decode) / 1000;
  }

  // -------------------------------------------------------------------------------------
  // Step
  // -------------------------------------------------------------------------------------

  step(dt: number, wallClock: Date): void {
    let left = dt;
    while (left > 1e-6) {
      const h = Math.min(0.05, left);
      this.substep(h, wallClock);
      left -= h;
    }
    this.viewTimer += dt;
    if (this.viewTimer >= 0.1) {
      this.viewTimer = 0;
      this.refreshViews();
    }
  }

  private substep(dt: number, now: Date): void {
    this.t += dt;
    const t = this.t;
    this.burstExtra = Math.max(0, this.burstExtra - dt * (100 / 30));
    this.usersTarget = this.computeUsers();
    const flow = this.topo.flow;

    // Users join and leave.
    for (let u = 0; u < MAX_USERS; u++) {
      if (u < this.usersTarget) {
        if (this.uState[u] === U_OFF) {
          this.uState[u] = U_THINK;
          this.uDue[u] = t + Math.random() * 2;
        }
      } else if (this.uState[u] === U_THINK) {
        this.uState[u] = U_OFF;
      }
    }

    // Completions.
    for (let k = this.activeN - 1; k >= 0; k--) {
      const r = this.active[k];
      const ph = this.rPhase[r];
      if (ph === P_VLLM_RUN && t >= this.rDue[r]) this.finishModel(r);
      else if (ph === P_RAG && t >= this.rDue[r]) {
        this.setPhase(r, P_VLLM_WAIT);
        this.qVllm.push(r, this.rGen[r]);
        this.vllmWaitN++;
        this.fire(this.pToVllm);
      }
    }

    // chatbot-api semaphore: wait up to 8 s, then 504.
    if (flow.type === 'direct') {
      for (;;) {
        const r = this.qApi.peek(this.rPhase, this.rGen, P_API_WAIT);
        if (r < 0 || t - this.rT[r] < flow.api.semaphoreTimeoutSec) break;
        this.qApi.pop(this.rPhase, this.rGen, P_API_WAIT);
        this.apiWaitN--;
        this.markFail(flow.api.node);
        this.fire(this.pErr);
        const u = this.rUser[r];
        this.release(r);
        this.userDone(u);
      }
    }

    // Client timeout (25 s).
    for (let u = 0; u < MAX_USERS; u++) {
      if (this.uState[u] !== U_WAIT || t - this.uSent[u] < CLIENT.timeoutSec) continue;
      const r = this.uReq[u];
      if (r >= 0) this.abandon(r);
      this.userDone(u);
    }

    // New requests.
    for (let u = 0; u < MAX_USERS; u++) {
      if (this.uState[u] !== U_THINK || t < this.uDue[u]) continue;
      if (u >= this.usersTarget) {
        this.uState[u] = U_OFF;
        continue;
      }
      const r = this.alloc(u);
      if (r < 0) break;
      this.uState[u] = U_WAIT;
      this.uReq[u] = r;
      this.uSent[u] = t;
      this.fire(this.pIn);
      if (flow.type === 'direct') {
        if (flow.interceptor) {
          this.markFlow(flow.interceptor);
          this.setPhase(r, P_INTERCEPT);
          this.qIntercept.push(r, this.rGen[r]);
          this.interceptN++;
        } else {
          this.markFlow(flow.entry);
          this.enterApi(r);
        }
      } else {
        this.markFlow(flow.edge);
        if (flow.sideStores) {
          this.fire(this.pKv);
          this.fire(this.pPg);
          this.markFlow(flow.sideStores.cache);
          this.markFlow(flow.sideStores.memory);
        }
        this.setPhase(r, P_LAG);
        this.qLag.push(r, this.rGen[r]);
        this.lagN++;
      }
    }

    this.dispatch();
    this.runScalers(now);

    // Pods.
    this.vllmPods.step(dt);
    this.apiPods?.step(dt);
    this.edgePods?.step(dt);
    this.workerPods?.step(dt);
    this.pausePods?.step(dt);
    this.dispatch();
  }

  private enterApi(r: number): void {
    this.setPhase(r, P_API_WAIT);
    this.qApi.push(r, this.rGen[r]);
    this.apiWaitN++;
  }

  private dispatch(): void {
    const t = this.t;
    const flow = this.topo.flow;
    if (flow.type === 'direct') {
      const apiReady = this.apiPods?.ready() ?? 0;
      if (flow.interceptor && apiReady > 0) {
        for (;;) {
          const r = this.qIntercept.pop(this.rPhase, this.rGen, P_INTERCEPT);
          if (r < 0) break;
          this.interceptN--;
          this.fire(this.pAdmit);
          this.enterApi(r);
        }
      }
      const apiCap = apiReady * flow.api.maxInflight;
      while (this.apiBusy < apiCap) {
        const r = this.qApi.pop(this.rPhase, this.rGen, P_API_WAIT);
        if (r < 0) break;
        this.apiWaitN--;
        this.apiBusy++;
        this.rHold[r] |= H_API;
        if (flow.api.ragLookupMs > 0) {
          // cmd/chatbot-api: the RAG lookup runs inside the slot, before the model call.
          this.setPhase(r, P_RAG);
          this.rDue[r] = t + flow.api.ragLookupMs / 1000;
        } else {
          this.setPhase(r, P_VLLM_WAIT);
          this.qVllm.push(r, this.rGen[r]);
          this.vllmWaitN++;
          this.fire(this.pToVllm);
        }
      }
    } else {
      const workerCap = (this.workerPods?.ready() ?? 0) * flow.worker.concurrency;
      while (this.workerBusy < workerCap) {
        const r = this.qLag.pop(this.rPhase, this.rGen, P_LAG);
        if (r < 0) break;
        this.lagN--;
        this.workerBusy++;
        this.rHold[r] |= H_WORKER;
        this.setPhase(r, P_RAG);
        this.rDue[r] = t + flow.worker.ragLookupMs / 1000;
        this.fire(this.pDispatch);
      }
    }
    const vllmCap = this.vllmPods.ready() * this.vllm.maxBatch;
    while (this.vllmBusy < vllmCap) {
      const r = this.qVllm.pop(this.rPhase, this.rGen, P_VLLM_WAIT);
      if (r < 0) break;
      this.vllmWaitN--;
      this.vllmBusy++;
      this.setPhase(r, P_VLLM_RUN);
      this.rDue[r] = t + this.vllmServiceSec();
    }
  }

  private finishModel(r: number): void {
    const flow = this.topo.flow;
    this.vllmBusy--;
    this.markFlow(this.vllm.node);
    const u = this.rUser[r];
    if (flow.type === 'direct') {
      if (this.rHold[r] & H_API) this.apiBusy--;
      this.markFlow(flow.api.node);
      this.fire(this.pResp);
    } else {
      if (this.rHold[r] & H_WORKER) this.workerBusy--;
      this.markFlow(flow.worker.node);
      this.markFlow(flow.pubsub);
      if (u >= 0) {
        this.fire(this.pReply);
        if (flow.sideStores) {
          this.fire(this.pArchive);
          this.markFlow(flow.sideStores.archive);
        }
      } else {
        this.fire(this.pReplyOrphan);
        this.orphans--;
      }
    }
    this.release(r);
    this.userDone(u);
  }

  /** The user gave up. Direct path: the request is cancelled. Queue path: the job stays and runs for nobody. */
  private abandon(r: number): void {
    const flow = this.topo.flow;
    const ph = this.rPhase[r];
    if (flow.type === 'direct') {
      if (ph === P_INTERCEPT) {
        this.interceptN--;
        this.markFail(flow.interceptor ?? flow.entry);
      } else if (ph === P_API_WAIT) {
        this.apiWaitN--;
        this.markFail(flow.api.node);
      } else if (ph === P_RAG) {
        this.markFail(flow.api.node);
      } else if (ph === P_VLLM_WAIT) {
        this.vllmWaitN--;
        this.markFail(this.vllm.node);
      } else if (ph === P_VLLM_RUN) {
        this.vllmBusy--;
        this.markFail(this.vllm.node);
      }
      if (this.rHold[r] & H_API) this.apiBusy--;
      this.release(r);
      return;
    }
    this.rUser[r] = -1;
    this.orphans++;
    if (ph === P_LAG) this.markFail(flow.stream);
    else if (ph === P_RAG) this.markFail(flow.worker.node);
    else this.markFail(this.vllm.node);
  }

  // -------------------------------------------------------------------------------------
  // Scalers
  // -------------------------------------------------------------------------------------

  private podsOf(id: string): PodSet | null {
    if (id === this.vllm.node) return this.vllmPods;
    const flow = this.topo.flow;
    if (flow.type === 'direct' && id === flow.api.node) return this.apiPods;
    if (flow.type === 'queue' && id === flow.worker.node) return this.workerPods;
    return null;
  }

  private setDesired(s: ScalerRt, pods: PodSet, next: number): void {
    if (next === pods.desired) return;
    pods.desired = next;
    this.fire(s.scalePath);
  }

  private avgKv(): number {
    const ready = this.vllmPods.ready();
    if (ready === 0) return 0;
    if (this.vllmBusy === 0 && this.vllmWaitN === 0) return 0.08;
    const running = this.vllmBusy / ready;
    const waiting = this.vllmWaitN / ready;
    return Math.min(0.99, 0.12 + (running / this.vllm.maxBatch) * 0.76 + waiting * 0.03);
  }

  private runScalers(now: Date): void {
    const t = this.t;
    for (const s of this.scalers) {
      const p = s.p;
      const pods = this.podsOf(p.target);
      if (!pods) continue;
      const current = pods.desired;

      if (p.type === 'hpa-cpu') {
        const ready = Math.max(1, pods.ready());
        const flow = this.topo.flow;
        const maxInflight = flow.type === 'direct' ? flow.api.maxInflight : 1;
        // HPA reads metrics-server CPU against the 200m request (M1), not the chatbot_cpu_simulated_ratio
        // gauge. The I/O-bound pod measured 3–4% in the stage-01 benchmark runs: ~3% idle, ~4% with
        // every MAX_INFLIGHT slot busy.
        const slotsBusyPerPod = this.apiBusy / ready;
        const cpuPct = 3 + Math.min(1, slotsBusyPerPod / maxInflight);
        if (t >= s.nextSync) {
          s.nextSync = t + p.behaviour.syncSec;
          this.fire(s.signalPath);
          const ratio = cpuPct / p.cpuTargetPct;
          const raw = Math.abs(ratio - 1) <= p.behaviour.tolerance ? current : Math.ceil(current * ratio);
          this.setDesired(s, pods, s.hpa.decide(t, current, raw));
        }
        s.note = `CPU ${Math.round(cpuPct)}% < ${p.cpuTargetPct}% target`;
        s.facts = [
          ['Modelled CPU', `${Math.round(cpuPct)}% of the 200m request (metrics-server; measured 3–4%)`],
          ['Target', `${p.cpuTargetPct}% average utilization`],
          ['Decision', cpuPct < p.cpuTargetPct ? 'below target, no scale-up' : 'above target'],
        ];
        continue;
      }

      if (p.type === 'keda-http') {
        const conc = this.activeN;
        if (conc > 0) s.lastActive = t;
        if (t >= s.nextPoll) {
          s.nextPoll = t + 2;
          if (conc > 0 || current > 0) this.fire(s.signalPath);
          if (conc > 0 && current === 0) {
            this.setDesired(s, pods, 1);
            s.nextSync = t + p.behaviour.syncSec;
          } else if (conc === 0 && current > 0 && t - s.lastActive >= p.scaledownPeriodSec) {
            this.setDesired(s, pods, 0);
          }
        }
        if (pods.desired > 0 && t >= s.nextSync) {
          s.nextSync = t + p.behaviour.syncSec;
          const raw = Math.ceil(conc / p.targetConcurrency);
          this.setDesired(s, pods, s.hpa.decide(t, pods.desired, raw));
        }
        const want = Math.min(s.hpa.max, Math.ceil(conc / p.targetConcurrency));
        s.want = want;
        s.note =
          pods.desired === 0
            ? 'scaled to zero'
            : conc === 0
              ? `idle · zero after ${Math.max(0, Math.ceil(p.scaledownPeriodSec - (t - s.lastActive)))} s`
              : `${conc} in flight · want ${want}`;
        s.facts = [
          ['In-flight requests', String(conc)],
          ['Target per pod', String(p.targetConcurrency)],
          ['Triggers want', `${want} pods (capped at max ${s.hpa.max})`],
          ['Desired pods', `${pods.desired} (scale-up rate limits each step)`],
        ];
        continue;
      }

      if (p.type === 'keda-redis') {
        const lag = this.lagN;
        const pel = this.workerBusy;
        if (lag > 0 || pel > 0) s.lastActive = t;
        if (t >= s.nextPoll) {
          s.nextPoll = t + p.pollingSec;
          this.fire(s.signalPath);
          if ((lag > 0 || pel > 0) && current === 0) {
            this.setDesired(s, pods, 1);
            s.nextSync = t + p.behaviour.syncSec;
          } else if (lag === 0 && pel === 0 && current > 0 && t - s.lastActive >= p.cooldownSec) {
            this.setDesired(s, pods, 0);
          }
        }
        if (pods.desired > 0 && t >= s.nextSync) {
          s.nextSync = t + p.behaviour.syncSec;
          const byLag = Math.ceil(lag / p.lagCount);
          const byPel = Math.ceil(pel / p.pelCount);
          const cur = Math.max(1, pods.desired);
          const lagRatio = lag / (p.lagCount * cur);
          const pelRatio = pel / (p.pelCount * cur);
          const tol = p.behaviour.tolerance;
          const raw = Math.abs(lagRatio - 1) <= tol && Math.abs(pelRatio - 1) <= tol ? cur : Math.max(byLag, byPel);
          this.setDesired(s, pods, s.hpa.decide(t, pods.desired, raw));
        }
        const want = Math.min(s.hpa.max, Math.max(Math.ceil(lag / p.lagCount), Math.ceil(pel / p.pelCount)));
        s.want = want;
        s.note = `lag ${lag} · PEL ${pel} · want ${want}`;
        s.facts = [
          ['Stream lag', `${lag} (target ${p.lagCount} per pod)`],
          ['PEL (read, not acked)', `${pel} (target ${p.pelCount} per pod)`],
          ['Triggers want', `${want} pods (capped at max ${s.hpa.max})`],
          ['Desired pods', `${pods.desired} (scale-up rate limits each step)`],
        ];
        continue;
      }

      // keda-prom
      if (t >= s.nextScrape) {
        s.nextScrape = t + p.scrapeSec;
        s.scrapedWaiting = this.vllmWaitN;
        s.scrapedKv = this.avgKv();
        this.fire(s.signalPath);
      }
      if (t >= s.nextPoll) {
        s.nextPoll = t + p.pollingSec;
        this.fire(s.signalPath2);
      }
      const cron = p.cron ? cronActive(p.cron, now) : false;
      if (t >= s.nextSync) {
        s.nextSync = t + p.behaviour.syncSec;
        const cur = Math.max(1, pods.desired);
        const tol = p.behaviour.tolerance;
        const wRatio = s.scrapedWaiting / (p.waitingThreshold * cur);
        const byWaiting = Math.abs(wRatio - 1) <= tol ? cur : Math.ceil(s.scrapedWaiting / p.waitingThreshold);
        const kvRatio = s.scrapedKv / p.kvThreshold;
        const byKv = Math.abs(kvRatio - 1) <= tol ? cur : Math.ceil(cur * kvRatio);
        const byCron = cron && p.cron ? p.cron.desired : 0;
        const raw = Math.max(byWaiting, byKv, byCron);
        this.setDesired(s, pods, s.hpa.decide(t, pods.desired, raw));
      }
      const held = pods.desired > pods.ready() ? 0 : s.hpa.heldFor(t, pods.desired);
      const curNow = Math.max(1, pods.desired);
      s.want = Math.min(
        s.hpa.max,
        Math.max(
          Math.ceil(s.scrapedWaiting / p.waitingThreshold),
          Math.ceil(curNow * (s.scrapedKv / p.kvThreshold)),
          cron && p.cron ? p.cron.desired : 0,
        ),
      );
      s.note = `waiting ${s.scrapedWaiting} · KV ${s.scrapedKv.toFixed(2)}${p.cron ? ` · cron ${cron ? 'on' : 'off'}` : ''}`;
      s.facts = [
        ['vLLM waiting (scraped)', `${s.scrapedWaiting} (target ${p.waitingThreshold} per pod)`],
        ['KV-cache (scraped)', `${s.scrapedKv.toFixed(2)} (target ${p.kvThreshold})`],
        ...(p.cron ? ([['Cron 08–19 Mon–Fri', cron ? 'active → floor 2' : 'inactive']] as Array<[string, string]>) : []),
        ['Triggers want', `${s.want} pods (capped at max ${s.hpa.max})`],
        ['Desired pods', `${pods.desired} (scale-up rate limits each step)`],
        ...(held > 0 ? ([['Scale-down held', `stabilization window, ${Math.ceil(held)} s left`]] as Array<[string, string]>) : []),
      ];
    }
  }

  // -------------------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------------------

  private statusOf(id: string, saturated: boolean, busy: boolean): NodeStatus {
    if ((this.failUntil.get(id) ?? -1) > this.t) return 'failing';
    if (saturated) return 'saturated';
    return busy || this.t - (this.flowSeen.get(id) ?? -1e9) < 1 ? 'ok' : 'idle';
  }

  private fillPods(view: NodeState, pods: PodSet, busy: number, slots: number): void {
    pods.distributeBusy(busy, slots);
    view.pods = pods.pods;
    view.desired = pods.desired;
    view.ready = pods.ready();
    view.busy = busy;
    view.capacity = view.ready * slots;
  }

  refreshViews(): void {
    this.viewVersion++;
    const flow = this.topo.flow;
    const scalerByNode = new Map<string, ScalerRt>();
    for (const s of this.scalers) {
      const p = s.p;
      if (p.type === 'hpa-cpu') scalerByNode.set(p.controller, s);
      else scalerByNode.set(p.scaler, s);
    }

    for (const node of this.topo.nodes) {
      const v = this.nodes.get(node.id)!;
      v.facts = [];
      v.waiting = 0;
      v.waitingLabel = '';
      if (!node.used) {
        v.status = 'idle';
        v.note = node.unusedNote ?? '';
        continue;
      }
      const id = node.id;

      if (id === 'users') {
        const waiting = this.uState.reduce((n, s) => n + (s === U_WAIT ? 1 : 0), 0);
        v.busy = waiting;
        v.note = `${this.usersTarget} users`;
        v.status = this.usersTarget > 0 ? 'ok' : 'idle';
        v.facts = [
          ['Users', String(this.usersTarget)],
          ['Waiting for an answer', String(waiting)],
          ['Load', this.autoWaves ? 'Auto waves' : 'Manual'],
        ];
        continue;
      }

      if (id === this.vllm.node) {
        this.fillPods(v, this.vllmPods, this.vllmBusy, this.vllm.maxBatch);
        v.waiting = this.vllmWaitN;
        v.waitingLabel = 'vLLM waiting';
        v.status = this.statusOf(id, this.vllmWaitN > 0, this.vllmBusy > 0);
        v.note = podNote(v);
        v.facts = [['KV-cache (modelled)', this.avgKv().toFixed(2)]];
        continue;
      }

      if (flow.type === 'direct') {
        if (id === flow.api.node && this.apiPods) {
          this.fillPods(v, this.apiPods, this.apiBusy, flow.api.maxInflight);
          v.waiting = this.apiWaitN;
          v.waitingLabel = 'semaphore wait';
          v.status = this.statusOf(id, this.apiWaitN > 0, this.apiBusy > 0);
          v.note = podNote(v);
          if (v.status === 'failing') v.facts.push(['Failing', 'requests hit the 8 s semaphore timeout (504)']);
          continue;
        }
        if (id === flow.interceptor) {
          v.waiting = this.interceptN;
          v.waitingLabel = 'held by interceptor';
          const apiReady = this.apiPods?.ready() ?? 0;
          v.status = this.statusOf(id, this.interceptN > 0 && apiReady === 0, this.activeN > 0);
          v.note = this.interceptN > 0 ? `holding ${this.interceptN}` : this.activeN > 0 ? 'forwarding' : 'no traffic';
          continue;
        }
        if (id === flow.entry) {
          v.status = this.statusOf(id, false, this.activeN > 0);
          v.note = this.activeN > 0 ? 'routing' : 'no traffic';
          continue;
        }
      } else {
        if (id === flow.edge && this.edgePods) {
          const sessions = this.uState.reduce((n, s) => n + (s === U_WAIT ? 1 : 0), 0);
          this.fillPods(v, this.edgePods, 0, 0);
          v.busy = sessions;
          v.status = this.statusOf(id, false, sessions > 0);
          v.note = `${sessions} open streams`;
          continue;
        }
        if (id === flow.stream) {
          v.waiting = this.lagN;
          v.waitingLabel = 'stream lag';
          const workerCap = (this.workerPods?.ready() ?? 0) * flow.worker.concurrency;
          v.status = this.statusOf(id, this.lagN > 0 && this.workerBusy >= workerCap, this.lagN + this.workerBusy > 0);
          v.note = `lag ${this.lagN} · PEL ${this.workerBusy}`;
          v.facts = [
            ['Lag (unread)', String(this.lagN)],
            ['PEL (read, not acked)', String(this.workerBusy)],
            ['Jobs nobody waits for', String(this.orphans)],
          ];
          continue;
        }
        if (id === flow.worker.node && this.workerPods) {
          this.fillPods(v, this.workerPods, this.workerBusy, flow.worker.concurrency);
          const full = v.capacity > 0 && this.workerBusy >= v.capacity;
          v.status = this.statusOf(id, full && this.lagN > 0 && this.vllmWaitN === 0, this.workerBusy > 0);
          v.note = podNote(v);
          continue;
        }
        if (id === flow.pubsub) {
          v.status = this.statusOf(id, false, false);
          v.note = v.status === 'ok' ? 'tokens to the edge' : 'no traffic';
          continue;
        }
        if (flow.pause && id === flow.pause.node && this.pausePods) {
          this.fillPods(v, this.pausePods, 0, 0);
          const pre = this.pausePods.preemptedCount();
          v.status = 'idle';
          v.note = pre > 0 ? `${pre} preempted` : 'holding headroom';
          continue;
        }
        if (flow.sideStores && (id === flow.sideStores.cache || id === flow.sideStores.memory || id === flow.sideStores.archive)) {
          v.status = this.statusOf(id, false, false);
          v.note = v.status === 'ok' ? 'in use' : 'no traffic';
          continue;
        }
      }

      const s = scalerByNode.get(id);
      if (s) {
        v.note = s.note;
        v.facts = s.facts;
        v.status = 'idle';
        continue;
      }
      if (id === 'prometheus') {
        v.note = 'scraping vLLM';
        v.status = 'idle';
        continue;
      }
      if (id === 'metrics-server') {
        v.note = 'kubelet CPU · 15 s';
        v.status = 'idle';
        continue;
      }
      if (id === 'keda-operator') {
        const parts: string[] = [];
        const facts: Array<[string, string]> = [];
        for (const sc of this.scalers) {
          const pods = this.podsOf(sc.p.target);
          const short = sc.p.target === 'mock-vllm' ? 'vLLM' : sc.p.target === 'rag-worker' && this.scalers.length > 1 ? 'workers' : sc.p.target;
          if (!pods) continue;
          parts.push(`${short} ${pods.desired}`);
          facts.push([`${sc.p.target} desired`, `${pods.desired}; triggers want ${sc.want}, the scale-up rate limits each step`]);
        }
        v.note = `desired ${parts.join(' · ')}`;
        v.facts = facts;
        v.status = 'idle';
        continue;
      }
      if (id === 'hpa') {
        v.status = 'idle';
      }
    }
  }
}
