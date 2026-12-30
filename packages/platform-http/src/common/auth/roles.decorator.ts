import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'roles';

/** 声明接口允许访问的角色列表（任一匹配即放行）。 */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
