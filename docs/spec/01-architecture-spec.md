# Spec 01 — 系统架构与安全隔离规格

## 1. 目标与边界
本规格定义 `agent-runtime-server` 在**离线内网 Kubernetes（linux/amd64）**环境下的总体架构、服务职责边界与安全隔离策略，面向数百人规模企业内网，与公司既有或独立部署的外部 SSO（Keycloak + LDAP/AD）解耦协作。

## 2. 系统拓扑

```mermaid
flowchart LR
  User["企业用户浏览器"] -->|"HTTPS"| GW["企业网关 / 负载均衡 (可选)"]
  GW -->|"HTTP :8080"| Console["agent-console (Vue 3 + Nginx)"]
  Console -->|"/api/* (SSE proxy_buffering off)"| CP["agent-control-plane (NestJS BFF)"]

  User -.->|"OIDC 登录 / 注销重定向"| SSO["集群外独立 Keycloak 26.8.3 + LDAP/AD"]
  CP -.->|"OIDC Discovery / Token / UserInfo"| SSO

  CP -->|"REST + AG-UI SSE"| RT["agent-runtime-server (Hono + Claude Agent SDK)"]
  CP -->|"管理 API"| MCP["mcp-hub (Headless, Group 隔离)"]
  CP -->|"管理 API (/bifrost-llm-gateway)"| BF["bifrost-llm-gateway (Virtual Key)"]
  CP -->|"Public API"| LF["langfuse (可观测)"]

  RT -->|"Anthropic 协议 + Virtual Key"| BF
  RT -->|"MCP Group Route"| MCP
  RT -->|"OTel / OpenInference"| LF
  BF -->|"OTLP"| LF
```

## 3. 服务职责矩阵

| 服务 | 镜像基础 | 运行 UID | 暴露面 | 核心职责 |
| :--- | :--- | :--- | :--- | :--- |
| `agent-console` | `nginx:1.27-alpine` | nginx | 唯一 Web 入口 | 承载对话、Agent/Skill 编排、MCP/Bifrost 治理、链路审计、系统与 SSO 热配置界面 |
| `agent-control-plane` | `node:22.22.3-alpine` | `1000` | 仅集群内 `ClusterIP:8080` | 身份解析、RBAC、OIDC 客户端、热配置持久化、聚合 4 大引擎与 SSE 透传 |
| `agent-runtime-server` | `node:22-bookworm-slim` | `10001` | 仅集群内 `ClusterIP:8080` | 多智能体执行（`AGENT.md` + Skill 白名单 + MCP Group）、AG-UI SSE 流、HITL 审批、OTel 上报 |
| `mcp-hub` | 开源镜像 | 默认 | 仅集群内 `ClusterIP:8080` | `DISABLE_WEB=true`，关闭全局路由，强制 `enableGroupNameRoute=true` 按组暴露工具 |
| `bifrost-llm-gateway` | 开源镜像 | 默认 | 仅集群内 `ClusterIP:8080` | 统一上游大模型池、Virtual Key 配额与路由、OTLP 导出 |
| `langfuse` | 开源镜像 | 默认 | 仅集群内 `ClusterIP:8080` | 接收 OTel Trace/Span，向控制面提供只读审计 API |
| `keycloak`（集群外） | `keycloak:26.8.3` 预构建 | 非 root | 内网独立服务器 | 独立企业身份源（LDAP/AD 联邦），供 GitLab / Jira / Wiki / 本平台等统一登录 |

## 4. 安全隔离设计
1. **凭证隔离**：`agent-runtime-server` 不持有 `SSO_SESSION_SECRET`、`BIFROST_ADMIN_TOKEN`、`MCP_HUB_ADMIN_PASSWORD`、`LANGFUSE_SECRET_KEY`（仅在需要上报 OTel 时持有最小权限的写密钥），即使 Agent 调用 Bash 工具也无法横向窃取控制面管理凭证。
2. **工具面隔离**：每个 Agent 通过 `agents-store` 绑定独立的 `mcpGroup` 与 `allowedSkills`；`mcp-hub` 关闭全局路由，确保 A 智能体无法枚举或调用 B 智能体的 MCP 工具。
3. **文件与权限隔离**：
   - `agent-runtime-server` 挂载独立 PVC 至 `/data`（`workspaces` / `claude-config` / `agents` / `skills`），非 root UID `10001` 运行，禁用 Claude 自动更新与遥测。
   - `agent-control-plane` 挂载 1Gi PVC 至 `/data`，非 root UID `1000` + `fsGroup: 1000`，仅持久化 `/data/sso-settings.json`。
4. **模块与可观测隔离**：`apps/runtime` 采用纯 ESM + 官方 `@langfuse/otel`；`apps/control-plane` 采用 NestJS CJS + `@nova-cbb/observability`，避免单进程内双 OTel Provider 冲突。
