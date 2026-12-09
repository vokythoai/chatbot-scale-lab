import type { PodTiming } from '../model/topology';
import type { PodPhase, PodView } from './types';

interface PodRt extends PodView {
  /** Seconds spent in the current phase. */
  t: number;
}

/**
 * Pods of one Deployment with the Kubernetes lifecycle
 * Pending → ContainerCreating → Running → Terminating.
 */
export class PodSet {
  readonly pods: PodRt[] = [];
  desired: number;
  private nextId = 1;
  /** Called when a new pod is created; return true to skip Pending (scheduled onto preempted headroom). */
  onCreate?: () => boolean;
  /** Called when a terminating pod is gone. */
  onRemoved?: () => void;

  constructor(
    private readonly timing: PodTiming,
    initialRunning: number,
  ) {
    this.desired = initialRunning;
    for (let i = 0; i < initialRunning; i++) this.add('Running');
  }

  private add(phase: PodPhase): PodRt {
    const used = new Set(this.pods.map((p) => p.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const pod: PodRt = { id: this.nextId++, slot, phase, progress: phase === 'Running' ? 1 : 0, busy: 0, preempted: false, t: 0 };
    this.pods.push(pod);
    return pod;
  }

  ready(): number {
    let n = 0;
    for (const p of this.pods) if (p.phase === 'Running') n++;
    return n;
  }

  /** Pods that count toward the replica count (not terminating). */
  active(): number {
    let n = 0;
    for (const p of this.pods) if (p.phase !== 'Terminating') n++;
    return n;
  }

  /** Converge pod count on `desired` and advance phases. Returns true when the pod list changed. */
  step(dt: number): boolean {
    let changed = false;
    let active = this.active();
    while (active < this.desired) {
      const skipPending = this.onCreate?.() ?? false;
      this.add(skipPending ? 'ContainerCreating' : 'Pending');
      active++;
      changed = true;
    }
    if (active > this.desired) {
      // Newest pods go first.
      for (let i = this.pods.length - 1; i >= 0 && active > this.desired; i--) {
        const p = this.pods[i];
        if (p.phase === 'Terminating' || p.preempted) continue;
        p.phase = 'Terminating';
        p.t = 0;
        p.progress = 0;
        active--;
        changed = true;
      }
    }
    for (let i = this.pods.length - 1; i >= 0; i--) {
      const p = this.pods[i];
      if (p.preempted) continue;
      p.t += dt;
      if (p.phase === 'Pending') {
        p.progress = Math.min(1, p.t / this.timing.pendingSec);
        if (p.t >= this.timing.pendingSec) this.enter(p, 'ContainerCreating');
      } else if (p.phase === 'ContainerCreating') {
        p.progress = Math.min(1, p.t / this.timing.creatingSec);
        if (p.t >= this.timing.creatingSec) {
          this.enter(p, 'Running');
          p.progress = 1;
          changed = true;
        }
      } else if (p.phase === 'Terminating') {
        p.progress = Math.min(1, p.t / this.timing.terminatingSec);
        if (p.t >= this.timing.terminatingSec) {
          this.pods.splice(i, 1);
          changed = true;
          this.onRemoved?.();
        }
      }
    }
    return changed;
  }

  private enter(p: PodRt, phase: PodPhase): void {
    p.phase = phase;
    p.t = 0;
    p.progress = 0;
  }

  /** Pause pods: evict one running pod (it waits in Pending). */
  preemptOne(): boolean {
    for (const p of this.pods) {
      if (p.phase === 'Running' && !p.preempted) {
        p.phase = 'Pending';
        p.preempted = true;
        p.progress = 0;
        p.t = 0;
        p.busy = 0;
        return true;
      }
    }
    return false;
  }

  /** Pause pods: reschedule one preempted pod. */
  backfillOne(): boolean {
    for (const p of this.pods) {
      if (p.preempted) {
        p.preempted = false;
        this.enter(p, 'ContainerCreating');
        return true;
      }
    }
    return false;
  }

  preemptedCount(): number {
    let n = 0;
    for (const p of this.pods) if (p.preempted) n++;
    return n;
  }

  /** Spread `busy` slots evenly across ready pods (round-robin load balancing). */
  distributeBusy(busy: number, slotsPerPod: number): void {
    const ready = this.ready();
    let idx = 0;
    for (const p of this.pods) {
      if (p.phase !== 'Running') {
        p.busy = 0;
        continue;
      }
      const share = Math.floor(busy / ready) + (idx < busy % ready ? 1 : 0);
      p.busy = Math.min(slotsPerPod, share);
      idx++;
    }
  }

  /** LIVE mode: replace pods with observed phases. */
  setObserved(phases: PodPhase[]): void {
    while (this.pods.length > phases.length) this.pods.pop();
    while (this.pods.length < phases.length) this.add('Running');
    for (let i = 0; i < phases.length; i++) {
      const p = this.pods[i];
      p.phase = phases[i];
      p.progress = phases[i] === 'Running' ? 1 : 0.5;
      p.preempted = false;
    }
  }
}
