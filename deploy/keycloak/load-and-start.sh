#!/usr/bin/env bash
# 内网独立服务器一键导入并启动 Keycloak SSO（直连内网已有 PostgreSQL）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ -f "images/SHA256SUMS" ]]; then
  echo "== 1/3 校验 SSO 离线镜像完整性 =="
  (
    cd images
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum -c SHA256SUMS
    else
      shasum -a 256 -c SHA256SUMS
    fi
  )
fi

echo "== 2/3 导入 Keycloak 离线镜像 (linux/amd64) =="
for tarfile in images/*.tar.gz; do
  echo "  -> docker load: $(basename "$tarfile")"
  gzip -dc "$tarfile" | docker load
done

if [[ ! -f ".env" ]]; then
  echo ""
  echo "[提示] 未检测到 .env 文件，已为你生成模板，请先编辑填写内网 PostgreSQL 地址与密码后再重新执行："
  cp .env.example .env
  echo "  vim $SCRIPT_DIR/.env"
  echo "  $SCRIPT_DIR/load-and-start.sh"
  exit 0
fi

if grep -q "replace-with-" .env; then
  echo "[ERROR] .env 中仍包含 replace-with- 占位密码，请先修改 .env 后再启动。" >&2
  exit 1
fi

echo "== 3/3 使用 Docker Compose 启动独立 SSO =="
if docker compose version >/dev/null 2>&1; then
  docker compose up -d
  docker compose ps
elif command -v docker-compose >/dev/null 2>&1; then
  docker-compose up -d
  docker-compose ps
else
  echo "[ERROR] 未检测到 docker compose 或 docker-compose 命令" >&2
  exit 1
fi

echo ""
echo "[OK] Keycloak SSO 已启动，健康检查端点：http://127.0.0.1:${KC_MGMT_PORT:-9000}/sso/health/ready"
