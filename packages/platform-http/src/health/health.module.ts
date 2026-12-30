import { Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { ApolloConfigReadinessContributor } from './apollo-config.readiness';
import { HealthController } from './health.controller';
import { ReadinessRegistry } from './readiness.registry';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
  providers: [ReadinessRegistry, ApolloConfigReadinessContributor],
  exports: [ReadinessRegistry],
})
export class HealthModule implements OnModuleInit, OnModuleDestroy {
  private unregisterApollo?: () => void;

  constructor(
    private readonly readiness: ReadinessRegistry,
    private readonly apollo: ApolloConfigReadinessContributor,
  ) {}

  onModuleInit(): void {
    this.unregisterApollo = this.readiness.register(this.apollo);
  }

  onModuleDestroy(): void {
    this.unregisterApollo?.();
  }
}
