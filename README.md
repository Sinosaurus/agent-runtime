# agent-runtime-server

企业级离线可部署 AI 智能体平台统一 Monorepo，将 **智能体执行内核**（原 `agent-runtime`）、**控制面 BFF**（基于 `nova-business-service`）与 **统一前端控制台**（Vue 3 + Element Plus）整合在同一仓库管理，同时在运行态保持**容器级安全隔离**。

## 架构概览（同仓双后端 + 统一前端 + 集群外独立 SSO）

| 层级 | 应用 / 组件 | 技术栈 | 运行位置 | 职责 |
| :--- | :--- | :--- | :--- | :--- |
| 统一入口前端 | `apps/console` | Vue 3 + TS + Vite + Element Plus + Pinia | K8s (`ClusterIP:8080`) | 唯一对外 Web 控制台；Nginx 反代 `/api/`（SSE 关闭缓冲） |
| 控制面 BFF | `apps/control-plane` | NestJS 11 + TypeScript (CJS/SWC) | K8s (`ClusterIP:8080`) | 统一鉴权、RBAC、SSO 客户端、热配置持久化、聚合 4 大引擎管理 API |
| 智能体执行内核 | `apps/runtime` | Hono 5 + Claude Agent SDK (ESM) | K8s (`ClusterIP:8080`) | 多智能体 `AGENT.md`、Skill 白名单、MCP Group 隔离、AG-UI SSE、HITL 审批、Langfuse OTel |
| 共享底座包 | `packages/*` | TypeScript | Monorepo 内部 | `config` / `platform-http` / `logger` / `observability` / `contracts` / `service-clients` |
| 独立企业 SSO | Keycloak 26.8.3 (`deploy/keycloak/`) | Keycloak + PostgreSQL 16 | **K8s 集群外独立内网服务器** | 对接公司 LDAP/AD，供 GitLab / Jira / Wiki / 本平台等共用 |
| 内部无头引擎 | `mcp-hub` / `bifrost-llm-gateway` / `langfuse` | 开源镜像 (`deploy/k8s/`) | K8s (`ClusterIP:8080`) | MCP 路由与分组隔离、私有模型网关与 Virtual Key、全链路可观测 |

> **为什么同仓但不合进同一个 Node 进程？**
> `apps/runtime` 会通过 Claude Agent SDK 执行 `Bash` / `python3` / `ripgrep` / `git`（`node:22-bookworm-slim`），而 `apps/control-plane` 持有 SSO Session Secret 与各引擎管理密钥（`node:22-alpine`）。独立进程/Pod 避免工具调用越权读取控制面密钥，也避免 ESM（Hono + `@langfuse/otel`）与 CJS（NestJS + `@nova-cbb/observability`）的 OTel Provider 冲突。

---

## 快速启动与依赖分层

完整启动步骤与依赖矩阵见 **[`docs/startup-and-dependencies.md`](./docs/startup-and-dependencies.md)**，核心分层如下：

### 1. 环境前置依赖
- **Node.js**: `^22.19.0 || ^24.15.0 || >=26.0.0`
- **pnpm**: `>=10.0.0`（锁定 `pnpm@10.14.0`，仓库禁止直接使用 `npm` / `yarn`）

### 2. 首次安装依赖（需联网执行一次以生成锁文件）
```bash
pnpm install
```

### 3. 本地最小联调启动（零中间件，无需 Redis / PG / Apollo / Keycloak）
只需一个兼容 Anthropic 协议的模型 Key（或指向内网 Bifrost），分 3 个终端启动：

```bash
# 终端 1：启动智能体执行内核（默认端口 8081）
ANTHROPIC_BASE_URL=http://127.0.0.1:8082/bifrost-llm-gateway/anthropic \
ANTHROPIC_API_KEY=sk-xxx \
AGENT_DATA_DIR=./.data/runtime \
pnpm dev:runtime

# 终端 2：启动控制面 BFF（默认端口 3000，免登 skip 模式，无 Apollo/PG/Redis）
AGENT_RUNTIME_URL=http://127.0.0.1:8081/agent-runtime-server \
SSO_AUTH_MODE=skip \
SSO_SETTINGS_FILE=./.data/sso-settings.json \
pnpm dev:control-plane

# 终端 3：启动 Vue 3 统一控制台（默认端口 5173，自动代理 /api -> 3000）
pnpm dev:console
```

访问 `http://127.0.0.1:5173` 即可联调对话、Agent/Skill 管理与系统设置。

### 4. 构建与校验
```bash
pnpm check                  # 全仓 lint + typecheck + build
pnpm build:runtime          # 仅构建执行内核
pnpm build:control-plane    # 仅构建控制面及共享 packages
pnpm build:console          # 仅构建 Vue 3 前端
```

### 5. 离线镜像打包（`linux/amd64`）
```bash
pnpm docker:build:runtime         # agent-runtime/runtime:latest
pnpm docker:build:control-plane   # agent-runtime/control-plane:latest
pnpm docker:build:console         # agent-runtime/console:latest
pnpm docker:build:keycloak        # nova-cbb/keycloak-offline:26.8.3（部署在 K8s 外独立服务器）
```

---

## 文档导航

- **[启动与依赖分层说明](./docs/startup-and-dependencies.md)**：必选 vs 可选依赖、本地联调 vs K8s 生产启动顺序
- **[AI 与工程协作指南](./AGENTS.md)**：仓库约定、代码红线、校验命令与常见坑位
- **技术规格说明书（Spec）**：
  - [01 架构与安全隔离规格](./docs/spec/01-architecture-spec.md)
  - [02 接口与流式协议规格](./docs/spec/02-api-and-protocol-spec.md)
  - [03 独立 SSO、认证模式与 RBAC 规格](./docs/spec/03-auth-and-rbac-spec.md)
  - [04 离线构建、K8s 部署与运维规格](./docs/spec/04-deployment-and-ops-spec.md)
