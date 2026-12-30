import { Module } from '@nestjs/common';
import { ApplicationConfigModule } from '@nova-cbb/config';
import { AuditServiceClient } from './audit-service.client';
import { AuthServiceClient } from './auth-service.client';
import { MessageServiceClient } from './message-service.client';
import { ServiceHttpClient } from './service-http.client';

@Module({
  imports: [ApplicationConfigModule],
  providers: [ServiceHttpClient, AuthServiceClient, AuditServiceClient, MessageServiceClient],
  exports: [ServiceHttpClient, AuthServiceClient, AuditServiceClient, MessageServiceClient],
})
export class ServiceClientsModule {}
