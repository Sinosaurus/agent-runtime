export interface RuntimeMetricsSnapshot {
  activeRuns: number;
  maxConcurrency: number;
  totalRunsStarted: number;
  totalRunsCompleted: number;
  totalRunsFailed: number;
  totalRunsAborted: number;
  totalRejected429: number;
  pendingInteractions: number;
  draining: boolean;
}

export class ConcurrencyManager {
  private active = 0;
  private totalStarted = 0;
  private totalCompleted = 0;
  private totalFailed = 0;
  private totalAborted = 0;
  private totalRejected = 0;
  private pendingInteractions = 0;
  private draining = false;
  private drainResolvers: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  tryAcquire(): boolean {
    if (this.draining || this.active >= this.maxConcurrency) {
      this.totalRejected += 1;
      return false;
    }
    this.active += 1;
    this.totalStarted += 1;
    return true;
  }

  release(outcome: 'completed' | 'failed' | 'aborted'): void {
    this.active = Math.max(0, this.active - 1);
    if (outcome === 'completed') this.totalCompleted += 1;
    else if (outcome === 'failed') this.totalFailed += 1;
    else this.totalAborted += 1;

    if (this.draining && this.active === 0) {
      for (const resolve of this.drainResolvers) resolve();
      this.drainResolvers = [];
    }
  }

  incInteractions(): void {
    this.pendingInteractions += 1;
  }

  decInteractions(): void {
    this.pendingInteractions = Math.max(0, this.pendingInteractions - 1);
  }

  startDraining(): void {
    this.draining = true;
  }

  isDraining(): boolean {
    return this.draining;
  }

  hasCapacity(): boolean {
    return !this.draining && this.active < this.maxConcurrency;
  }

  waitForDrain(timeoutMs: number): Promise<void> {
    if (this.active === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), timeoutMs);
      this.drainResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  snapshot(): RuntimeMetricsSnapshot {
    return {
      activeRuns: this.active,
      maxConcurrency: this.maxConcurrency,
      totalRunsStarted: this.totalStarted,
      totalRunsCompleted: this.totalCompleted,
      totalRunsFailed: this.totalFailed,
      totalRunsAborted: this.totalAborted,
      totalRejected429: this.totalRejected,
      pendingInteractions: this.pendingInteractions,
      draining: this.draining,
    };
  }

  toPrometheusText(): string {
    const s = this.snapshot();
    return [
      '# HELP agent_runtime_active_runs Number of currently active agent executions',
      '# TYPE agent_runtime_active_runs gauge',
      `agent_runtime_active_runs ${s.activeRuns}`,
      '# HELP agent_runtime_max_concurrency Configured max concurrent runs per pod',
      '# TYPE agent_runtime_max_concurrency gauge',
      `agent_runtime_max_concurrency ${s.maxConcurrency}`,
      '# HELP agent_runtime_pending_interactions Number of HITL approvals/clarifications waiting for user',
      '# TYPE agent_runtime_pending_interactions gauge',
      `agent_runtime_pending_interactions ${s.pendingInteractions}`,
      '# HELP agent_runtime_runs_total Total agent runs by status',
      '# TYPE agent_runtime_runs_total counter',
      `agent_runtime_runs_total{status="started"} ${s.totalRunsStarted}`,
      `agent_runtime_runs_total{status="completed"} ${s.totalRunsCompleted}`,
      `agent_runtime_runs_total{status="failed"} ${s.totalRunsFailed}`,
      `agent_runtime_runs_total{status="aborted"} ${s.totalRunsAborted}`,
      `agent_runtime_runs_total{status="rejected"} ${s.totalRejected429}`,
      '',
    ].join('\n');
  }
}
