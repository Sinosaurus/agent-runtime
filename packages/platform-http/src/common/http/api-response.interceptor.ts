import { CallHandler, ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { map, type Observable } from 'rxjs';

export interface ApiResponse<T> {
  code: number;
  message: string;
  data: T;
  timestamp: number;
  requestId?: string;
}

@Injectable()
export class ApiResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request & { id?: string }>();
    if (/(?:^|\/)(?:health|mcp|stream|agui)(?:\/|$)/.test(request.path)) return next.handle();

    const statusCode = context.switchToHttp().getResponse().statusCode;

    return next.handle().pipe(
      map((data: unknown): ApiResponse<unknown> => ({
        code: statusCode,
        message: 'success',
        data,
        timestamp: Date.now(),
        requestId: request.id,
      })),
    );
  }
}
