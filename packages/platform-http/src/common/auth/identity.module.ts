import { Module } from '@nestjs/common';
import { ServiceClientsModule } from '@nova-cbb/service-clients';
import { GatewayIdentityResolver } from './gateway-identity.resolver';
import { IdentityResolver } from './identity.resolver';

@Module({
  imports: [ServiceClientsModule],
  providers: [GatewayIdentityResolver, IdentityResolver],
  exports: [ServiceClientsModule, GatewayIdentityResolver, IdentityResolver],
})
export class IdentityModule {}
