# Spec 04 — 离线构建、K8s 部署与运维规格

## 1. 离线构建规范（`linux/amd64`）
所有镜像必须在联网构建机完成依赖安装与编译，目标内网环境**零外网访问**：

| 镜像 | 构建命令 | 基础镜像 | 说明 |
| :--- | :--- | :--- | :--- |
| `agent-runtime/runtime:latest` | `pnpm docker:build:runtime` | `node:22-bookworm-slim` | 预装 `git` / `ripgrep` / `python3` / `jq` / `curl` / `tini`；预写 `~/.claude.json` 跳过首次引导；UID `10001` |
| `agent-runtime/control-plane:latest` | `pnpm docker:build:control-plane` | `node:22.22.3-alpine` | 基于单锁文件 `pnpm deploy --prod` 产物；默认 `AGENT_CONTROL_PLANE_STANDALONE=true`；UID `1000` |
| `agent-runtime/console:latest` | `pnpm docker:build:console` | `nginx:1.27-alpine` | 静态产物 + SSE 关闭缓冲的 `nginx.conf`；监听 `8080` |
| `nova-cbb/keycloak-offline:26.8.3` | `pnpm docker:build:keycloak` | `quay.io/keycloak/keycloak:26.8.3` | 构建期执行 `kc.sh build --db=postgres --http-relative-path=/sso`，运行期 `start --optimized`（**部署于 K8s 外独立服务器**） |

## 2. K8s 单文件清单硬规范
位于 `deploy/k8s/` 的所有清单均遵循统一基线：
- **单文件闭环**：每服务 1 个 YAML，顺序包含 `ConfigMap` + 可选 `PersistentVolumeClaim` + `Deployment` + `Service (ClusterIP:8080)`。
- **统一命名与命名空间**：同一文件内 `metadata.name` 与 `app` 标签一致，`namespace: default`。
- **离线精简约定**：不使用 `Secret`（密钥集中在 `ConfigMap` 便于客户现场统一审阅替换）、不使用 `Ingress`（由现场既有网关/LB 统一接入 `agent-console:8080`）、所有容器强制 `imagePullPolicy: IfNotPresent`。
- **健康检查**：
  - `agent-control-plane`：`/api/health/ready`、`/api/health/live`（端口 `8080`）
  - `agent-runtime-server`：`/agent-runtime-server/health`（端口 `8080`）
  - `agent-console`：`/`（端口 `8080`）

## 3. 持久化存储（PVC）清单
| 服务 | PVC 名称 | 挂载路径 | 最小容量 | 权限要求 | 用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `agent-runtime-server` | `agent-runtime-server` | `/data` | `10Gi` | UID/GID `10001` | Agent 工作区、`AGENT.md`、Skill 文件、Claude 配置 |
| `agent-control-plane` | `agent-control-plane` | `/data` | `1Gi` | `runAsUser/runAsGroup/fsGroup: 1000` | 热配置 `/data/sso-settings.json` |

## 4. 上线前必须替换的占位项清单
1. **`deploy/k8s/agent-control-plane.yaml`**：
   - `SSO_SESSION_SECRET`（32 位以上随机字符串）
   - `OIDC_ISSUER_URL` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_REDIRECT_URI` / `SSO_FRONTEND_URL`（若启用 `oidc` 模式；也可先以 `gateway` 启动后在界面配置）
   - `MCP_HUB_ADMIN_PASSWORD`、`BIFROST_ADMIN_TOKEN`、`LANGFUSE_PUBLIC_KEY`、`LANGFUSE_SECRET_KEY`
   - 若 K8s CoreDNS 无法解析外部 SSO 域名，取消 `hostAliases` 注释绑定内网 IP；若外部 SSO 用自签名 CA，挂载证书并设置 `NODE_EXTRA_CA_CERTS`。
2. **`deploy/k8s/agent-runtime-server.yaml`**：
   - 上游模型网关 Key（Bifrost Virtual Key 或私有 LLM Key）及按需的 `REDIS_URL` / `LANGFUSE_*`。
3. **`deploy/keycloak/docker-compose.yml`**（独立服务器）：
   - `KC_DB_PASSWORD`、`KC_BOOTSTRAP_ADMIN_PASSWORD`、`KC_HOSTNAME`。

## 5. 集群外 SSO 独立运维要点
- 独立服务器建议配置 PostgreSQL 每日 `pg_dump` 备份（含 Realm、Client、LDAP Federation 配置）。
- 为 GitLab、Jira、Wiki、`nova-agent-console` 分别在同一个 `enterprise` Realm 下创建独立 OIDC Client，共享一套 LDAP 用户与组映射。
