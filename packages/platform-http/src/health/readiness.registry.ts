import { Injectable } from '@nestjs/common';
import { HealthIndicatorService, type HealthIndicatorResult } from '@nestjs/terminus';

export interface ReadinessCheckResult {
  status: 'up' | 'down';
  details?: Readonly<Record<string, unknown>>;
}

export interface ReadinessContributor {
  readonly name: string;
  check(): ReadinessCheckResult | Promise<ReadinessCheckResult>;
}

@Injectable()
export class ReadinessRegistry {
  private readonly contributors = new Map<string, ReadinessContributor>();

  constructor(private readonly indicator: HealthIndicatorService) {}

  register(contributor: ReadinessContributor): () => void {
    const name = contributor.name.trim();
    if (!/^[a-z][a-z0-9_-]*$/i.test(name)) {
      throw new TypeError('Readiness contributor name must be a non-empty identifier');
    }
    if (this.contributors.has(name)) {
      throw new Error(`Readiness contributor is already registered: ${name}`);
    }
    this.contributors.set(name, contributor);
    return () => {
      if (this.contributors.get(name) === contributor) this.contributors.delete(name);
    };
  }

  indicators(): Array<() => Promise<HealthIndicatorResult>> {
    return [...this.contributors.entries()].map(([name, contributor]) => async () => {
      const check = this.indicator.check(name);
      try {
        const result = await contributor.check();
        const details = { ...result.details };
        return result.status === 'up' ? check.up(details) : check.down(details);
      } catch {
        // Contributor exceptions must affect readiness without exposing driver errors or secrets.
        return check.down({ message: 'Readiness contributor failed' });
      }
    });
  }
}
