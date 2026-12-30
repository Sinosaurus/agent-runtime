import { Body, Controller, Get, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  parseCookieHeader,
  Public,
  Roles,
  SSO_SESSION_COOKIE_NAME,
  verifySsoSessionToken,
  type AuthenticatedUser,
} from '@nova-cbb/platform-http';
import type { Request, Response } from 'express';
import type { SsoClientConfig } from './sso.config';
import { SSO_STATE_COOKIE_NAME, SsoService } from './sso.service';

@ApiTags('SSO Integration')
@Controller('sso')
export class SsoController {
  constructor(private readonly ssoService: SsoService) {}

  @Public()
  @Get('config')
  @ApiOperation({ summary: '获取当前认证模式（OIDC / 网关托管 / 跳过登录）及 401 退出策略' })
  getSsoConfig() {
    return this.ssoService.getPublicClientInfo();
  }

  @Roles('admin')
  @Get('settings')
  @ApiOperation({ summary: '获取可编辑的 SSO 与 401 策略配置（仅管理员）' })
  getSettings() {
    return this.ssoService.getEditableSettings();
  }

  @Roles('admin')
  @Put('settings')
  @ApiOperation({ summary: '热更新 SSO 登录模式、独立 Keycloak OIDC 参数及 401 策略（仅管理员）' })
  updateSettings(@Body() body: Record<string, unknown>) {
    return this.ssoService.updateSettings(body as Partial<SsoClientConfig>);
  }

  @Roles('admin')
  @Post('test-discovery')
  @ApiOperation({ summary: '测试独立 SSO (Keycloak/OIDC) Discovery 连通性（仅管理员）' })
  testDiscovery(@Body() body: { issuerUrl?: string }) {
    return this.ssoService.testDiscovery(body?.issuerUrl);
  }

  @Public()
  @Get('login')
  @ApiOperation({ summary: '跳转至企业独立 SSO（OIDC）登录页' })
  async login(@Query('returnTo') returnTo: string | undefined, @Res() res: Response) {
    const config = this.ssoService.getConfig();
    const { authorizationUrl, stateCookieValue } =
      await this.ssoService.createAuthorizationRedirect(returnTo);

    res.cookie(SSO_STATE_COOKIE_NAME, stateCookieValue, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: 10 * 60 * 1000,
      path: '/',
    });
    res.redirect(302, authorizationUrl);
  }

  @Public()
  @Get('callback')
  @ApiOperation({ summary: '独立 SSO（OIDC）授权码回调，签发本服务会话 Cookie' })
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!code || !state) {
      res.status(400).json({ message: 'Missing OIDC code or state' });
      return;
    }
    const cookies = parseCookieHeader(req.headers.cookie);
    const config = this.ssoService.getConfig();
    const result = await this.ssoService.completeCallback(
      code,
      state,
      cookies[SSO_STATE_COOKIE_NAME],
    );

    res.clearCookie(SSO_STATE_COOKIE_NAME, { path: '/' });
    res.cookie(result.cookieName, result.sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: result.maxAgeMs,
      path: '/',
    });
    res.redirect(302, result.returnTo);
  }

  @Get('me')
  @ApiOperation({ summary: '获取当前已认证用户信息与角色' })
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }

  @Public()
  @Post('logout')
  @ApiOperation({ summary: '退出本服务会话，并返回独立 SSO 或网关退出地址' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = parseCookieHeader(req.headers.cookie);
    const existing = cookies[SSO_SESSION_COOKIE_NAME]
      ? verifySsoSessionToken(cookies[SSO_SESSION_COOKIE_NAME])
      : undefined;

    res.clearCookie(SSO_SESSION_COOKIE_NAME, { path: '/' });
    res.clearCookie(SSO_STATE_COOKIE_NAME, { path: '/' });

    const config = this.ssoService.getConfig();
    const ssoLogoutUrl =
      config.gatewayLogoutUrl ||
      (await this.ssoService.buildLogoutUrl(existing?.idToken)) ||
      config.unauthorizedRedirectUrl ||
      undefined;
    return { ok: true, ssoLogoutUrl };
  }
}
