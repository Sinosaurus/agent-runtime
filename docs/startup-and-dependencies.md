# 项目启动与依赖分层说明

本文档严格区分 **必选依赖 / 可选引擎 / 集群外基础设施** 与 **本地最小启动 / 全功能联调 / 离线 K8s 生产部署** 三种运行形态，避免启动时把不必要的中间件当成强依赖。

---

## 一、依赖分层矩阵

### 1. 本仓库自研服务（3 个可独立部署的镜像）

| 服务目录 | 包名 | 本地默认端口 | K8s 端口 | 强依赖 | 可选依赖（不配自动降级） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `apps/runtime` | `@agent-runtime/runtime` | `8081` | `8080` | 兼容 Anthropic 协议的 LLM 入口（直连或 Bifrost）、本地可写目录 `AGENT_DATA_DIR` | Redis（多副本共享会话/HITL，不配回退内存）、MCP Hub、Langfuse |
| `apps/control-plane` | `@agent-runtime/control-plane` | `3000` | `8080` | `AGENT_RUNTIME_URL`、可写路径 `SSO_SETTINGS_FILE`（持久化热配置） | 集群外 Keycloak（`oidc` 模式才需要）、MCP Hub、Bifrost、Langfuse；**不依赖** Apollo / PG / Redis / MinIO / RocketMQ |
| `apps/console` | `@agent-runtime/console` | `5173` | `8080` | `apps/control-plane` (`/api` 代理目标) | 无 |

### 2. 集群内第三方无头引擎（位于 `deploy/k8s/`，按需启用）

| 组件 | 清单文件 | 角色 | 不部署时的表现 |
| :--- | :--- | :--- | :--- |
| `bifrost-llm-gateway` | `deploy/k8s/bifrost-llm-gateway.yaml` | 私有大模型统一出口 + 按 Agent 分配 Virtual Key + OTLP 转发 | `apps/runtime` 可直连私有 LLM 兼容接口；控制台「模型治理」页提示未配置 |
| `mcp-hub` | `deploy/k8s/mcp-hub.yaml` | Headless MCP 工具网关（`enableGroupNameRoute=true` 按组隔离） | 智能体仅使用内置工具与本地 Skill；控制台「MCP 治理」页提示未配置 |
| `langfuse` | 集群内已有部署 | OTel/OpenInference 链路存储与审计大盘 | `apps/runtime` 自动跳过 OTel 上报；控制台「可观测」页提示未配置 |
| `redis` | 集群内已有部署（可选） | `apps/runtime` 多副本会话与 HITL 审批状态共享 | 单副本部署时无需 Redis，自动回退进程内内存存储 |

### 3. 集群外独立基础设施（**不部署到 K8s**）

| 组件 | 部署参考 | 角色 | 与 K8s 平台的耦合关系 |
| :--- | :--- | :--- | :--- |
| **Keycloak 26.8.3** | `deploy/keycloak/Dockerfile` + `deploy/keycloak/docker-compose.yml` | 独立企业 SSO（对接公司 LDAP/AD，供 GitLab / Jira / Wiki / 自研系统共用） | **完全解耦**。`apps/control-plane` 仅作为标准 OIDC 客户端接入；若内网由上游网关托管认证，可在 Web 界面切为 `gateway` 或 `skip` 模式 |

---

## 二、三种启动方式

### 场景 A：本地最小联调（最快 3 分钟跑通）

**适用**：前端开发、Agent 对话调试、Skill 与 `AGENT.md` 验证。
**不需要**：Apollo、PostgreSQL、Redis、MinIO、RocketMQ、Keycloak、MCP Hub、Langfuse。

1. 安装依赖（根目录执行一次）：
   ```bash
   pnpm install
   ```
2. 准备本地数据目录：
   ```bash
   mkdir -p .data/runtime
   ```
3. 分别启动 3 个服务：
   ```bash
   # 1) 执行内核 (8081)
   ANTHROPIC_BASE_URL=https://your-llm-endpoint/anthropic \
   ANTHROPIC_API_KEY=sk-your-key \
   AGENT_DATA_DIR=./.data/runtime \
   AGENT_BASE_PATH=/agent-runtime-server \
   pnpm dev:runtime

   # 2) 控制面 BFF (3000) — 开启独立控制面开关，关闭 Apollo，默认 skip 免登
   AGENT_RUNTIME_URL=http://127.0.0.1:8081/agent-runtime-server \
   SSO_AUTH_MODE=skip \
   SSO_SETTINGS_FILE=./.data/sso-settings.json \
   pnpm dev:control-plane

   # 3) Vue 3 控制台 (5173)
   pnpm dev:console
   ```
4. 浏览器打开 `http://127.0.0.1:5173`。
   - Vite 已将 `/api/*` 自动代理至 `http://127.0.0.1:3000`。
   - 登录后可在 **「系统与 SSO 设置」** 页面热切换 `skip` / `gateway` / `oidc` 模式并测试 OIDC Discovery。

---

### 场景 B：本地全功能联调（接入外部 Keycloak + 第三方引擎）

在场景 A 基础上，将 `.env.example` 中的下游地址与 OIDC 参数按需注入到 `dev:control-plane`：

```bash
AGENT_RUNTIME_URL=http://127.0.0.1:8081/agent-runtime-server \
MCP_HUB_URL=http://127.0.0.1:3001/mcp-hub \
MCP_HUB_ADMIN_USER=admin \
MCP_HUB_ADMIN_PASSWORD=your-mcp-password \
BIFROST_URL=http://127.0.0.1:8082/bifrost-llm-gateway \
BIFROST_ADMIN_TOKEN=your-bifrost-token \
LANGFUSE_BASE_URL=http://127.0.0.1:3002 \
LANGFUSE_PUBLIC_KEY=pk-lf-xxx \
LANGFUSE_SECRET_KEY=sk-lf-xxx \
SSO_AUTH_MODE=oidc \
OIDC_ISSUER_URL=https://sso.corp.internal/sso/realms/enterprise \
OIDC_CLIENT_ID=nova-agent-console \
OIDC_CLIENT_SECRET=your-client-secret \
OIDC_REDIRECT_URI=http://127.0.0.1:5173/api/sso/callback \
SSO_FRONTEND_URL=http://127.0.0.1:5173/chat \
pnpm dev:control-plane
```

> 也可继续用 `SSO_AUTH_MODE=skip` 启动，再直接在 Web 界面的「系统与 SSO 设置」中填写 OIDC 参数、点「测试连通性」验证通过后再切为 `oidc`（自动落盘到 `SSO_SETTINGS_FILE`）。

---

### 场景 C：内网离线生产部署（K8s 集群 + 集群外独立 SSO）

#### 1. 在联网构建机构建 `linux/amd64` 镜像并导出 tar
```bash
pnpm install
pnpm check

pnpm docker:build:runtime
pnpm docker:build:control-plane
pnpm docker:build:console
pnpm docker:build:keycloak

docker save -o agent-platform-images-amd64.tar \
  agent-runtime/runtime:latest \
  agent-runtime/control-plane:latest \
  agent-runtime/console:latest
```

#### 2. 在 K8s 集群外的独立内网服务器运行 SSO（仅需一次，供多系统共用）
```bash
docker compose -f deploy/keycloak/docker-compose.yml up -d
```

#### 3. 在内网 K8s 集群按顺序启动平台
替换各 YAML 中 `ConfigMap` 的密钥与地址占位符后执行：

```bash
# 1) 底层第三方引擎（按需）
kubectl apply -f deploy/k8s/bifrost-llm-gateway.yaml
kubectl apply -f deploy/k8s/mcp-hub.yaml

# 2) 智能体执行内核
kubectl apply -f deploy/k8s/agent-runtime-server.yaml

# 3) 控制面 BFF + 统一前端控制台
kubectl apply -f deploy/k8s/agent-control-plane.yaml
kubectl apply -f deploy/k8s/agent-console.yaml
```

#### 4. K8s 连接集群外 SSO 必查项
- **DNS 解析**：若 K8s CoreDNS 无法解析外部 SSO 域名，取消 `deploy/k8s/agent-control-plane.yaml` 中 `hostAliases` 注释并填入 SSO 宿主机内网 IP。
- **出向网络**：确保 K8s Pod 可出向访问外部 SSO 的 `443` / `8080` 端口。
- **内网自签名 CA**：若外部 SSO 使用自签名证书，在 `agent-control-plane.yaml` 中挂载企业根证书并配置 `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/corp-ca.crt`。

---

## 三、常见启动排障速查

| 现象 | 原因 | 解决方法 |
| :--- | :--- | :--- |
| 控制面生产启动报 `APOLLO_ENABLED must be true` | 未开启独立控制面开关 | 设置 `AGENT_CONTROL_PLANE_STANDALONE=true` |
| 控制面保存 SSO 设置报 `EACCES` | 挂载 PVC 目录属主与容器非 root 用户 UID `1000` 不匹配 | 确保 Pod `securityContext` 保留 `runAsUser/runAsGroup/fsGroup: 1000` |
| 控制台流式对话卡顿、整段吐出 | 反代开启了响应缓冲 | 确认 `apps/console/nginx.conf` 与上游网关均配置 `proxy_buffering off` |
| OIDC 登录回调报 `fetch failed` 或证书错 | K8s Pod 无法解析外部 SSO 域名或未信任内网 CA | 配置 `hostAliases` 并挂载 `NODE_EXTRA_CA_CERTS` |
| `Bifrost` 管理接口返回 404 | `BIFROST_URL` 缺少 `BIFROST_BASE_PATH` 前缀 | 保持 `http://bifrost-llm-gateway.default.svc.cluster.local:8080/bifrost-llm-gateway` |
