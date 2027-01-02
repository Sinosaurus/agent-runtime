import { Module } from '@nestjs/common';
import { IdentityModule } from '@nova-cbb/platform-http';
import { AgentPlatformController } from './agent-platform.controller';
import { McpHubProxyController } from './mcp-hub-proxy.controller';
import { AgentRuntimeClient } from './clients/agent-runtime.client';
import { BifrostClient } from './clients/bifrost.client';
import { McpDefaultsStore } from './clients/mcp-defaults.store';
import { McpHubClient } from './clients/mcp-hub.client';
import { ModelCatalogStore } from './clients/model-catalog.store';
import { TraceStoreService } from './clients/trace-store.service';

@Module({
  imports: [IdentityModule],
  controllers: [AgentPlatformController, McpHubProxyController],
  providers: [
    AgentRuntimeClient,
    McpDefaultsStore,
    McpHubClient,
    ModelCatalogStore,
    BifrostClient,
    TraceStoreService,
  ],
  exports: [
    AgentRuntimeClient,
    McpDefaultsStore,
    McpHubClient,
    ModelCatalogStore,
    BifrostClient,
    TraceStoreService,
  ],
})
export class AgentPlatformModule {}
