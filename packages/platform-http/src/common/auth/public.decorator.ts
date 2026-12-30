import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * 标记路由为公开访问，跳过 AuthGuard 认证。
 * 用于健康检查、Swagger 文档等不需要认证的端点。
 *
 * @example
 * ```ts
 * @Public()
 * @Get('live')
 * live() { return { status: 'ok' }; }
 * ```
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
