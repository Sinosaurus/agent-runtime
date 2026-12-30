#!/usr/bin/env bash
# ==============================================================================
# 构建内网离线部署安装包（linux/amd64，不含 PostgreSQL / Redis / MinIO / Langfuse）
# 产物结构：
#   dist/agent-runtime-platform-offline-amd64-v<VERSION>.tar.gz
#     ├── README.md
#     ├── sso-docker-compose/               # 1. 独立 SSO（Keycloak 26.8.3，Docker Compose，复用内网 PG）
#     │   ├── images/keycloak-offline-26.8.3-amd64.tar.gz
#     │   ├── images/SHA256SUMS
#     │   ├── docker-compose.yml
#     │   ├── .env.example
#     │   └── load-and-start.sh
#     └── k8s-agent-platform/               # 2. 智能体平台（K8s 5 个核心服务，不含 Langfuse）
#         ├── images/
#         │   ├── agent-runtime-server-2.0.0-amd64.tar.gz
#         │   ├── agent-control-plane-2.0.0-amd64.tar.gz
#         │   ├── agent-console-2.0.0-amd64.tar.gz
#         │   ├── bifrost-latest-amd64.tar.gz
#         │   ├── mcphub-latest-amd64.tar.gz
#         │   └── SHA256SUMS
#         ├── k8s/*.yaml
#         └── scripts/{load-images.sh,deploy-k8s.sh}
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
VERSION="${VERSION:-2.0.0}"
KEYCLOAK_VERSION="${KEYCLOAK_VERSION:-26.8.3}"
PKG_NAME="agent-runtime-platform-offline-amd64-v${VERSION}"
DIST_DIR="$ROOT_DIR/dist"
STAGE_DIR="$DIST_DIR/$PKG_NAME"
SSO_DIR="$STAGE_DIR/sso-docker-compose"
K8S_STAGE_DIR="$STAGE_DIR/k8s-agent-platform"

MCPHUB_UPSTREAM="${MCPHUB_UPSTREAM:-samanhappy/mcphub:latest}"

mkdir -p "$DIST_DIR"
rm -rf "$STAGE_DIR"
mkdir -p "$SSO_DIR/images" "$K8S_STAGE_DIR/images" "$K8S_STAGE_DIR/k8s" "$K8S_STAGE_DIR/scripts"

build_amd64() {
  local tag="$1"
  local dockerfile="$2"
  local context="$3"
  echo "  -> 构建 $tag (linux/amd64)..."
  docker rmi -f "$tag" >/dev/null 2>&1 || true
  if docker buildx version >/dev/null 2>&1; then
    docker buildx build --pull=false --provenance=false --sbom=false --platform linux/amd64 --load -f "$dockerfile" -t "$tag" "$context"
  else
    DOCKER_DEFAULT_PLATFORM=linux/amd64 docker build --platform linux/amd64 -f "$dockerfile" -t "$tag" "$context"
  fi
}

verify_and_save() {
  local img="$1"
  local out="$2"
  local arch
  arch="$(docker image inspect --format '{{.Architecture}}' "$img")"
  if [[ "$arch" != "amd64" ]]; then
    echo "[ERROR] 镜像 $img 架构为 $arch，预期 amd64！" >&2
    exit 1
  fi
  echo "  -> 导出 $img (arch=$arch) -> $(basename "$out")"
  if docker save --help 2>&1 | grep -q -- '--platform'; then
    docker save --platform linux/amd64 "$img" | gzip -6 > "$out"
  else
    docker save "$img" | gzip -6 > "$out"
  fi
}

gen_sha256() {
  local dir="$1"
  (
    cd "$dir"
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum *.tar.gz > SHA256SUMS
    else
      shasum -a 256 *.tar.gz > SHA256SUMS
    fi
  )
}

echo "== 1/6 构建独立 SSO 离线镜像 (Keycloak ${KEYCLOAK_VERSION}, linux/amd64) =="
build_amd64 "agent-offline/keycloak-offline:${KEYCLOAK_VERSION}" \
  "$ROOT_DIR/deploy/keycloak/Dockerfile" \
  "$ROOT_DIR/deploy/keycloak"

echo "== 2/6 构建平台三端镜像 (runtime / control-plane / console, linux/amd64) =="
build_amd64 "agent-offline/agent-runtime-server:${VERSION}" \
  "$ROOT_DIR/apps/runtime/Dockerfile" \
  "$ROOT_DIR"

build_amd64 "agent-offline/agent-control-plane:${VERSION}" \
  "$ROOT_DIR/apps/control-plane/Dockerfile" \
  "$ROOT_DIR"

build_amd64 "agent-offline/agent-console:${VERSION}" \
  "$ROOT_DIR/apps/console/Dockerfile" \
  "$ROOT_DIR"

echo "== 3/6 构建离线加固版 Bifrost 与拉取 MCPHub (linux/amd64) =="
build_amd64 "agent-offline/bifrost:latest" \
  "$ROOT_DIR/deploy/bifrost/Dockerfile" \
  "$ROOT_DIR/deploy/bifrost"

docker pull --platform linux/amd64 "$MCPHUB_UPSTREAM"
docker tag "$MCPHUB_UPSTREAM" "agent-offline/mcphub:latest"

echo "== 4/6 校验 amd64 架构并导出全部 6 个镜像包 =="
verify_and_save "agent-offline/keycloak-offline:${KEYCLOAK_VERSION}" "$SSO_DIR/images/keycloak-offline-${KEYCLOAK_VERSION}-amd64.tar.gz"
verify_and_save "agent-offline/agent-runtime-server:${VERSION}"      "$K8S_STAGE_DIR/images/agent-runtime-server-${VERSION}-amd64.tar.gz"
verify_and_save "agent-offline/agent-control-plane:${VERSION}"       "$K8S_STAGE_DIR/images/agent-control-plane-${VERSION}-amd64.tar.gz"
verify_and_save "agent-offline/agent-console:${VERSION}"             "$K8S_STAGE_DIR/images/agent-console-${VERSION}-amd64.tar.gz"
verify_and_save "agent-offline/bifrost:latest"                       "$K8S_STAGE_DIR/images/bifrost-latest-amd64.tar.gz"
verify_and_save "agent-offline/mcphub:latest"                        "$K8S_STAGE_DIR/images/mcphub-latest-amd64.tar.gz"

gen_sha256 "$SSO_DIR/images"
gen_sha256 "$K8S_STAGE_DIR/images"

echo "== 5/6 复制部署清单、脚本与内网部署说明 =="
cp "$ROOT_DIR/deploy/keycloak/docker-compose.yml" \
   "$ROOT_DIR/deploy/keycloak/.env.example" \
   "$ROOT_DIR/deploy/keycloak/load-and-start.sh" \
   "$SSO_DIR/"
chmod +x "$SSO_DIR/load-and-start.sh"

cp "$ROOT_DIR"/deploy/k8s/*.yaml "$K8S_STAGE_DIR/k8s/"
cp "$ROOT_DIR/scripts/offline/load-images.sh" \
   "$ROOT_DIR/scripts/offline/deploy-k8s.sh" \
   "$K8S_STAGE_DIR/scripts/"
chmod +x "$K8S_STAGE_DIR/scripts/"*.sh

cat > "$STAGE_DIR/README.md" <<'EOF'
# 企业内网离线安装包部署指南（v2.0.0 / linux-amd64）

本安装包面向内网无外网环境，**不包含** PostgreSQL、Redis、MinIO 及 Langfuse（直接复用内网已有基础设施，Langfuse 后续按需接入）。

## 目录结构

- `sso-docker-compose/`：独立部署的企业 SSO（Keycloak 26.8.3），使用 Docker Compose 启动，直连内网已有 PostgreSQL。
- `k8s-agent-platform/`：K8s 集群部署的智能体平台 5 个核心服务（`agent-runtime-server`、`agent-control-plane`、`agent-console`、`bifrost-llm-gateway`、`mcp-hub`）。

## 一、独立部署 SSO（Docker Compose，复用内网 PostgreSQL）

1. 在内网已有 PostgreSQL 中预建 `keycloak` 数据库与账号：
   ```sql
   CREATE USER keycloak WITH PASSWORD '你的强密码';
   CREATE DATABASE keycloak OWNER keycloak ENCODING 'UTF8';
   ```
2. 将 `sso-docker-compose/` 拷贝到独立 SSO 服务器，配置 `.env` 并启动：
   ```bash
   cd sso-docker-compose
   cp .env.example .env
   vim .env          # 填写内网 PG 地址、密码、KC_HOSTNAME 与初始管理员密码
   ./load-and-start.sh
   ```
3. 验证就绪：访问本机管理端口 `9000` 的 `/sso/health/ready` 返回 `UP`。

## 二、K8s 部署智能体平台（5 个核心服务）

1. 导入 5 个 `linux/amd64` 镜像并推送到内网 Harbor：
   ```bash
   cd k8s-agent-platform
   ./scripts/load-images.sh --registry harbor.internal.local/ai --push
   ```
2. 按内网实际情况修改 `k8s/` 下各 ConfigMap 占位符（搜索 `CHANGEME`）：
   - `k8s/bifrost-llm-gateway.yaml`：修改 `providers.openai.network_config.base_url` 为内网模型服务地址（如 vLLM/SGLang），填写 `OPENAI_MODEL_API_KEY` 与 `auth_config.admin_password`。
   - `k8s/agent-runtime-server.yaml`：修改 `ANTHROPIC_MODEL` 为 `openai/<模型名>`；如需多副本可填内网已有 Redis（`REDIS_MODE=cluster` 与 `REDIS_NODES`）。
   - `k8s/mcp-hub.yaml`：修改 `ADMIN_PASSWORD`、`JWT_SECRET`、`MCPHUB_CREDENTIAL_ENCRYPTION_KEY`。
   - `k8s/agent-control-plane.yaml`：配置独立 SSO 参数（`SSO_AUTH_MODE=oidc` 或 `gateway`、`OIDC_ISSUER_URL`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`、`SSO_SESSION_SECRET`），并填写与上述一致的 `MCP_HUB_ADMIN_PASSWORD` 与 `BIFROST_ADMIN_TOKEN`（`Basic <base64(admin:密码)>`）。
3. 一键渲染镜像仓库并部署到 K8s：
   ```bash
   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --namespace default --dry-run
   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --namespace default
   ```
4. 入口 Service：将内网统一网关/Nginx 指向 `agent-console.<namespace>.svc.cluster.local:8080` 即可访问控制台（`/api/` 自动反代至 `agent-control-plane:8080`）。
EOF

echo "== 6/6 打包最终离线安装包 (.tar.gz + .sha256) =="
ARCHIVE_PATH="$DIST_DIR/${PKG_NAME}.tar.gz"
tar -C "$DIST_DIR" -czf "$ARCHIVE_PATH" "$PKG_NAME"
(
  cd "$DIST_DIR"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${PKG_NAME}.tar.gz" > "${PKG_NAME}.tar.gz.sha256"
  else
    shasum -a 256 "${PKG_NAME}.tar.gz" > "${PKG_NAME}.tar.gz.sha256"
  fi
)

echo ""
echo "[OK] 内网离线安装包已生成："
ls -lh "$ARCHIVE_PATH" "${ARCHIVE_PATH}.sha256"
