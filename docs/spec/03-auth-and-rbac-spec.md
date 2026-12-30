# Spec 03 — 独立 SSO、认证模式与 RBAC 规格

## 1. 设计原则
- **SSO 独立运行且不上 K8s**：企业选用开源 Keycloak 26.8.3（对接公司 LDAP/AD）部署在 K8s 之外的独立内网服务器，服务 GitLab / Jira / Wiki / 多套自研系统。
- **本平台仅作可配置客户端**：支持在 Web 控制台「系统与 SSO 设置」页实时切换认证模式与 401 退出策略，无需重建镜像或重启 Pod，配置落盘至 PVC `SSO_SETTINGS_FILE`（默认 `/data/sso-settings.json`）。

## 2. 三种认证模式

| 模式 (`authMode`) | 适用场景 | 登录页行为 | 后端身份解析顺序 |
| :--- | :--- | :--- | :--- |
| `oidc` | 直连集群外独立 Keycloak | 未登录进入 `/login`（开启 `autoRedirect` 时自动 302 跳转 Keycloak） | 网关 Header → OIDC HttpOnly Session Cookie / Bearer → 401 |
| `gateway` | 上游企业网关托管认证（如 OAuth2-Proxy / 企业统一网关） | 前端跳过登录页直接进入主界面 | 网关 Header → OIDC Cookie（兼容）→ 401 |
| `skip` | 本地开发联调 / 纯内网可信环境免登 | 前端跳过登录页 | 网关 Header → OIDC Cookie → 可配置的默认身份（`skipDefaultUser`） |

## 3. 全局 401 退出策略（覆盖 REST 与 SSE）
当上游网关会话过期或本地 OIDC Session 失效，任意 REST 请求（`axios`）或 AG-UI SSE 流（`fetch`）返回 HTTP `401` 时，前端通过带防重入锁的统一处理器清会话，并按 `on401Action` 执行：

| 策略 (`on401Action`) | 行为 | 典型配置 |
| :--- | :--- | :--- |
| `redirect-logout` | 调用 `POST /api/sso/logout` 清 Cookie，并重定向到 `unauthorizedRedirectUrl` / `gatewayLogoutUrl` / Keycloak SLO | 网关模式推荐（例：`/oauth2/sign_out`） |
| `redirect-login` | 清本地状态并跳转 `/login`（`oidc` 模式下可触发重新登录） | 直连 Keycloak 或本地调试推荐 |
| `reload` | 清本地状态并整页刷新，由上游网关重新接管 302 认证流程 | 上游网关自动拦截刷新场景 |

## 4. LDAP / AD 组到平台 RBAC 角色映射
Keycloak 通过 LDAP Federation 同步用户组（`groups` / `memberOf`，兼容标准组名与 AD DN 格式如 `CN=agent-admin,OU=Groups,DC=corp,DC=internal`），控制面回调时按以下规则映射：

| 平台角色 | 默认匹配组（可热配置） | 权限范围 |
| :--- | :--- | :--- |
| `admin` | `OIDC_ADMIN_GROUPS`（默认 `admin,agent-admin,Domain Admins`） | 全部功能 + MCP Server/Group 管理 + Bifrost Virtual Key 管理 + SSO 系统热配置 |
| `operator` | `OIDC_OPERATOR_GROUPS`（默认 `operator,agent-operator`） | 对话 + Agent/Skill 增删改 + Langfuse 链路审计 |
| `user` | 所有已认证用户默认具备 | 对话、HITL 审批、查看 Agent/Skill 列表与引擎概览 |

## 5. 会话与安全细节
- **OIDC 流程**：Authorization Code + PKCE（S256）+ 随机 `state`（均存放于短生命周期 `HttpOnly` + `SameSite=Lax` Cookie）。
- **本地 Session**：HMAC-SHA256 签名（密钥 `SSO_SESSION_SECRET`，生产需 32 位以上随机串），默认 TTL 8 小时（`SSO_SESSION_TTL_SECONDS=28800`），`HttpOnly` Cookie 传输，HTTPS 环境开启 `SSO_COOKIE_SECURE=true`。
- **热配置脱敏**：`GET /api/sso/settings` 永不回传 `clientSecret` 明文；`PUT /api/sso/settings` 若 `clientSecret` 留空则保留原值。
