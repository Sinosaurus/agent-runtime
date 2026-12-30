# AGENTS.md — 仓库工程规范与 AI 协作指南

本文件供后续人类工程师与 AI 编码代理（Claude Code / Cursor / Gemini 等）快速理解 `agent-runtime-server` 仓库边界、架构红线、开发规范与验证流程。

---

## 1. 仓库定位与目录地图

本仓库是**企业级离线 K8s AI 智能体平台**统一 Monorepo（`pnpm@10.14.0` + `turbo`），包含 3 个应用、6 个共享基础包、K8s 单文件部署清单以及集群外独立 SSO 部署参考：

```text
agent-runtime-server/
├── apps/
│   ├── runtime/          # @agent-runtime/runtime — 纯 ESM + Hono 5 + Claude Agent SDK 执行内核
│   ├── control-plane/    # @agent-runtime/control-plane — NestJS 11 BFF 控制面（SSO 客户端 / RBAC / 4 引擎聚合）
│   └── console/          # @agent-runtime/console — Vue 3 + TypeScript + Element Plus + Pinia 统一前端
├── packages/
│   ├── config/           # 环境变量与启动期校验（含 AGENT_CONTROL_PLANE_STANDALONE 开关）
│   ├── platform-http/    # 认证解析（Gateway / OIDC / Skip）、RBAC Guard、SSO 热配置持久化、响应拦截器
│   ├── logger/           # 结构化日志
│   ├── observability/    # OpenTelemetry 基础注册（供 control-plane 使用）
│   ├── contracts/        # 共享契约类型
│   └── service-clients/  # 上下游服务调用客户端封装
├── deploy/
│   ├── k8s/              # 严格单文件 K8s 清单（ConfigMap + 可选 PVC + Deployment + ClusterIP:8080）
│   └── keycloak/         # 集群外独立 SSO（Keycloak 26.8.3）离线镜像与 Docker Compose（不部署到 K8s）
├── scripts/
│   ├── require-pnpm.mjs  # 强制使用 pnpm
│   └── offline/          # 离线打包、镜像导入与部署脚本
└── docs/
    ├── startup-and-dependencies.md
    └── spec/             # 01~04 架构、协议、认证与部署规格书
```

---

## 2. 不可违背的架构红线（Invariants）

1. **执行内核与控制面必须保持进程/容器隔离**
   - `apps/runtime`（`node:22-bookworm-slim`，UID `10001`）执行 Agent 工具与 Shell 命令，**禁止**向其注入控制面管理密钥（`SSO_SESSION_SECRET`、`BIFROST_ADMIN_TOKEN`、`MCP_HUB_ADMIN_PASSWORD`），且严禁向 Claude Code 子进程透传 `TRACE_DATABASE_URL` / `DATABASE_URL`。
   - `apps/control-plane`（`node:22-alpine`，UID `1000`）只负责鉴权、治理与 SSE 代理转发，不直接执行 Claude Agent SDK。
2. **SSO 永远是集群外独立服务，绝不在本仓库自研 SSO/LDAP 服务器**
   - Keycloak 部署在 K8s 之外的独立内网服务器，供 GitLab / Jira / Wiki / 多套自研系统共用。
   - 本仓库只实现标准 OIDC Authorization Code + PKCE 客户端、网关 Header 信任与跳过登录三种可热切换模式。
3. **模块体系边界（ESM vs CJS）**
   - `apps/runtime` 是纯 **ESM**（`"type": "module"` + `moduleResolution: "NodeNext"`），相对导入必须带 `.js` 扩展名；使用 `@opentelemetry/sdk-node` + `@arizeai/openinference-instrumentation-claude-agent-sdk` + 自定义 `PostgresSpanProcessor` 将链路写入 PostgreSQL。
   - `apps/control-plane` 与 `packages/*` 是 **NestJS / CommonJS + SWC** 体系，使用 `@nova-cbb/observability`。
   - 不要在 `apps/runtime` 中直接导入 NestJS 或 `packages/platform-http`；跨服务一律走 HTTP/SSE 契约。
4. **SSE 流式链路禁令**
   - `packages/platform-http/src/common/http/api-response.interceptor.ts` 必须继续跳过 `/stream` 与 `/agui` 路径，避免包装 SSE 响应破坏流格式。
   - `apps/control-plane` 转发 SSE 必须使用 `Readable.fromWeb` + `pipeline`（避免 `no-await-in-loop` Lint 告警与背压泄漏）。
   - `apps/console/nginx.conf` 必须保持 `proxy_buffering off;`、`chunked_transfer_encoding on;`。
5. **全局 401 退出一致性**
   - `apps/console/src/api/http.ts` 对 REST (`axios`) 与 SSE (`fetch`) 均挂接了带防重入锁的 401 处理逻辑，按后端下发的 `on401Action`（`redirect-logout` / `redirect-login` / `reload`）执行退出。修改接口封装时不得绕过该拦截器。
6. **K8s 清单硬规范**
   - 每个服务**单文件**包含 `ConfigMap` + 可选 `PVC` + `Deployment` + `ClusterIP:8080` `Service`。
   - 统一 `metadata.name`，`namespace: default`，**不使用 `Secret`、不使用 `Ingress`**，`imagePullPolicy: IfNotPresent`。
   - `deploy/k8s/` 下**禁止**放入 Keycloak 清单（SSO 不上 K8s）。
   - 控制面容器非 root（UID `1000`）写 `/data/sso-settings.json`，Pod 必须保留 `securityContext: { runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 }`。
7. **离线内网优先（`linux/amd64`）**
   - 所有新增依赖必须进入 `pnpm-lock.yaml`，构建镜像不得在运行期请求外网。
   - 离线控制面生产启动依赖 `AGENT_CONTROL_PLANE_STANDALONE=true`（绕过原有 `nova-business-service` 强制 Apollo 校验）。

---

## 3. 关键文件索引（改哪里看这里）

| 需求方向 | 核心文件位置 |
| :--- | :--- |
| 修改认证模式 / 401 策略 / 热配置持久化 | `packages/platform-http/src/common/auth/sso-runtime-config.ts`、`identity.resolver.ts` |
| 修改 OIDC 登录 / 回调 / LDAP 组映射 RBAC | `apps/control-plane/src/modules/sso/sso.service.ts`、`sso.controller.ts` |
| 修改 RBAC 角色守卫 | `packages/platform-http/src/common/auth/roles.decorator.ts`、`roles.guard.ts` |
| 修改 4 大引擎代理与 SSE 透传 | `apps/control-plane/src/modules/agent-platform/clients/*.ts`、`agent-platform.controller.ts` |
| 修改独立控制面启动校验 | `packages/config/src/bootstrap-config.ts` |
| 修改多智能体配置 / Skill / MCP Group 隔离 | `apps/runtime/src/services/agents-store.ts`、`skills-store.ts`、`agent-executor.ts` |
| 修改 AG-UI SSE 协议 / HITL 审批 | `apps/runtime/src/app.ts`、`services/interaction-hub.ts`、`schemas/api.ts` |
| 修改 PG + OTel Trace 埋点与查询 | `apps/runtime/src/services/trace.service.ts`、`apps/control-plane/src/modules/agent-platform/clients/trace-store.service.ts` |
| 修改前端登录、401 退出、系统设置页 | `apps/console/src/api/http.ts`、`stores/auth.ts`、`views/SettingsView.vue` |
| 修改前端对话与治理页面 | `apps/console/src/views/{ChatView,AgentsView,SkillsView,GovernanceView,TracesView}.vue` |

---

## 4. 开发与提交前必跑校验

修改代码后，按范围执行以下命令，全部 0 报错再交付：

```bash
# 1. 全仓静态检查（oxlint --deny-warnings）
pnpm lint

# 2. 全仓 TypeScript / Vue 类型检查
pnpm typecheck

# 3. 全仓构建
pnpm build

# 4. 一键验收（等价于 lint + typecheck + build）
pnpm check

# 5. 校验全部 K8s 与 Compose YAML 语法（多文档解析）
node -e '
const fs = require("node:fs"), yaml = require("js-yaml");
for (const f of [
  "deploy/keycloak/docker-compose.yml",
  "deploy/k8s/agent-runtime-server.yaml",
  "deploy/k8s/agent-control-plane.yaml",
  "deploy/k8s/agent-console.yaml",
  "deploy/k8s/mcp-hub.yaml",
  "deploy/k8s/bifrost-llm-gateway.yaml"
]) {
  const docs = yaml.loadAll(fs.readFileSync(f, "utf8"));
  if (!docs.length) throw new Error("Empty: " + f);
  console.log("OK", f, docs.length);
}
'
```

---

## 5. 代码风格与常见坑位

- **包管理器**：强制使用 `pnpm`（`scripts/require-pnpm.mjs` 会拦截 `npm`/`yarn`）。
- **Lint 严格模式**：所有包均开启 `oxlint --deny-warnings`；禁止在循环内 `await` 流读取（改用 `Readable.fromWeb` + `pipeline`），禁止保留未使用的局部变量。
- **Bifrost 路径前缀**：`bifrost-llm-gateway` 配置了 `BIFROST_BASE_PATH="/bifrost-llm-gateway"`，调用管理 API 时必须带此前缀；健康检查在 `bifrost.client.ts` 中已做根路径 `/health` 兜底。
- **跨包修改顺序**：修改 `packages/*` 后，`apps/control-plane` 通过 `workspace:*` 消费其构建产物，提交前务必执行 `pnpm build:control-plane`（会自动先构建依赖包）。
- **外部 SSO 连通性**：控制面与集群外 Keycloak 通信走后端出向请求；若内网使用自签名证书，不要在代码里写 `NODE_TLS_REJECT_UNAUTHORIZED=0`，应通过 `NODE_EXTRA_CA_CERTS` 挂载企业根证书。
