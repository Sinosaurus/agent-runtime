import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditInterceptor } from './common/audit/audit.interceptor';
import { AuthGuard } from './common/auth/auth.guard';
import { IdentityModule } from './common/auth/identity.module';
import { RolesGuard } from './common/auth/roles.guard';
import { HttpExceptionFilter } from './common/errors/http-exception.filter';
import { ApiResponseInterceptor } from './common/http/api-response.interceptor';
import { RequestLogContextInterceptor } from './common/http/request-log-context.interceptor';
import { HealthModule } from './health/health.module';

@Module({
  imports: [IdentityModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 200 }]), HealthModule],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: RequestLogContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ApiResponseInterceptor },
  ],
  exports: [IdentityModule, HealthModule],
})
export class HttpPlatformModule {}
