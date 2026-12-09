import type { StageNumber } from '../model/topology';
import type { LiveTelemetryPayload } from './types';

/** Polls cmd/telemetry-bridge while LIVE mode is on. */
export class LiveTelemetryClient {
  private endpoint = 'http://localhost:8090/api/telemetry';
  private connected = false;
  private payload: LiveTelemetryPayload | null = null;
  private timer: number | null = null;
  private abortCtrl: AbortController | null = null;
  private gen = 0;

  onStageDetected?: (stage: StageNumber) => void;

  getEndpoint(): string {
    return this.endpoint;
  }

  isConnected(): boolean {
    return this.connected;
  }

  latest(): LiveTelemetryPayload | null {
    return this.connected ? this.payload : null;
  }

  start(endpoint?: string): void {
    if (endpoint) this.endpoint = endpoint;
    this.stop();
    const gen = ++this.gen;
    this.schedule(gen, 0);
  }

  stop(): void {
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
}
