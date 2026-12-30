import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService, BOOTSTRAP_CONFIG, type BootstrapConfig } from '@nova-cbb/config';
import type { ReadinessCheckResult, ReadinessContributor } from './readiness.registry';

@Injectable()
export class ApolloConfigReadinessContributor implements ReadinessContributor {
  readonly name = 'apollo_config';

  constructor(
    private readonly config: AppConfigService,
    @Inject(BOOTSTRAP_CONFIG) private readonly bootstrap: BootstrapConfig,
  ) {}

  check(): ReadinessCheckResult {
    const status = this.config.status;
    const details = {
      enabled: this.bootstrap.APOLLO_ENABLED,
      source: status.source,
      revision: status.revision,
      watching: status.watching,
      lastSuccessAt: status.lastSuccessAt,
      lastErrorAt: status.lastErrorAt,
      degraded: Boolean(status.lastErrorAt),
    };

    if (!this.bootstrap.APOLLO_ENABLED) return { status: 'up', details };
    if (status.source === 'local') {
      return {
        status: 'down',
        details: {
          ...details,
          reason: 'Apollo has not supplied a valid remote or cached snapshot',
        },
      };
    }
    return { status: 'up', details };
  }
}
