import { Module } from '@nestjs/common';
import { ServiceClientsModule } from '@nova-cbb/service-clients';
import { BusinessService } from './business.service';

@Module({
  imports: [ServiceClientsModule],
  providers: [BusinessService],
  exports: [BusinessService],
})
export class BusinessModule {}
