# Spec 02 — 接口契约与流式协议规格

## 1. 控制面 BFF 路由总览（`apps/control-plane`）

所有前端请求统一经 `/api/*` 访问控制面，由 `ApiResponseInterceptor` 统一包装为 `{ code, message, data, requestId }`（**`/stream` 与 `/agui` 流式接口与 OIDC 重定向接口除外**）。

### 1.1 认证与 SSO 热配置（`/api/sso/*`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/sso/config` | 公开 | 返回脱敏运行时配置（`authMode`、`on401Action`、`autoRedirect`、`loginUrl`、`logoutUrl` 等） |
| `GET` | `/api/sso/me` | 需身份 | 返回当前登录用户信息（`id`、`username`、`displayName`、`email`、`roles`、`groups`、`source`） |
| `GET` | `/api/sso/login` | 公开 | 生成 PKCE `code_verifier` / `state` 写入 HttpOnly Cookie，302 跳转至外部 Keycloak |
| `GET` | `/api/sso/callback` | 公开 | 校验 `state`、向外部 Keycloak 换取 Token、解析 LDAP 组映射角色、签发 HMAC HttpOnly Session Cookie 并重定向回前端 |
| `POST` | `/api/sso/logout` | 公开 | 清除本地 Session Cookie，按当前模式返回网关退出地址或 Keycloak SLO 地址 |
| `GET` | `/api/sso/settings` | `admin` | 读取完整 SSO 设置（`clientSecret` 脱敏） |
| `PUT` | `/api/sso/settings` | `admin` | 热更新认证模式、401 策略与 OIDC 参数并持久化到 `SSO_SETTINGS_FILE` |
| `POST` | `/api/sso/test-discovery` | `admin` | 服务端探测外部 Keycloak `.well-known/openid-configuration` 连通性 |

### 1.2 智能体平台聚合接口（`/api/platform/*`）

| 模块 | 方法与路径 | 最低角色 | 转发目标 |
| :--- | :--- | :--- | :--- |
| 引擎健康总览 | `GET /api/platform/overview` | `user` | 并行探测 Runtime / MCP Hub / Bifrost / Langfuse |
| 多智能体管理 | `GET /api/platform/agents` | `user` | `agent-runtime-server` |
| 多智能体写操作 | `POST/PUT/DELETE /api/platform/agents/:id?` | `operator` | `agent-runtime-server` |
| Skill 管理 | `GET /api/platform/skills`；`POST/PUT/DELETE /api/platform/skills/:id?` | `user` / `operator` | `agent-runtime-server` |
| 会话与对话流 | `GET /api/platform/sessions`；`POST /api/platform/chat/stream` | `user` | `agent-runtime-server`（AG-UI SSE 原样透传） |
| HITL 人工审批 | `POST /api/platform/interactions/:id/respond` | `user` | `agent-runtime-server` |
| MCP Server & Group 治理 | `GET/POST/PUT/DELETE /api/platform/mcp/servers`、`/groups` | `admin` | `mcp-hub` |
| Bifrost Virtual Key 治理 | `GET/POST/PUT/DELETE /api/platform/llm/virtual-keys` | `admin` | `bifrost-llm-gateway` |
| Langfuse 链路审计 | `GET /api/platform/traces`、`GET /api/platform/traces/:id` | `operator` | `langfuse` Public API |

## 2. AG-UI SSE 流式协议与 HITL 审批
- **请求**：`POST /api/platform/chat/stream`，JSON Body 包含 `agentId`、`sessionId`（可选）、`message`。
- **响应头**：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`、`X-Accel-Buffering: no`。
- **核心事件类型**：
  - `RUN_STARTED` / `RUN_FINISHED` / `RUN_ERROR`
  - `TEXT_MESSAGE_START` / `TEXT_MESSAGE_CONTENT` / `TEXT_MESSAGE_END`
  - `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END`
  - `CUSTOM`（HITL 审批请求事件，携带 `interactionId`、`toolName`、`input`；前端弹出「批准 / 拒绝」卡片并回调 `POST /api/platform/interactions/:id/respond`）。
- **透传实现约束**：控制面必须使用 `Readable.fromWeb` + `pipeline` 将上游流直写 Express `res`，严禁缓存完整响应体。

## 3. 下游引擎地址规范（K8s 默认）
- `AGENT_RUNTIME_URL`: `http://agent-runtime-server.default.svc.cluster.local:8080/agent-runtime-server`
- `MCP_HUB_URL`: `http://mcp-hub.default.svc.cluster.local:8080/mcp-hub`
- `BIFROST_URL`: `http://bifrost-llm-gateway.default.svc.cluster.local:8080/bifrost-llm-gateway`（含 `BIFROST_BASE_PATH`；健康检查支持根路径 `/health` 兜底）
- `LANGFUSE_BASE_URL`: `http://langfuse.default.svc.cluster.local:8080`
