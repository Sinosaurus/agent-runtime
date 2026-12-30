import { Module } from '@nestjs/common';
import { HealthModule } from '@nova-cbb/platform-http';
import { RedisModule } from '../redis/redis.module';
import { RocketMqService } from './rocketmq.service';

@Module({
  imports: [HealthModule, RedisModule],
  providers: [RocketMqService],
  exports: [RocketMqService],
})
export class MqModule {}
