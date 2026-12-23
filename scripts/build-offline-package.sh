#!/usr/bin/env bash
# 在联网机器上构建 linux/amd64 轻量离线部署安装包 (.tar.gz)
# 产物包含（仅 2 个核心镜像，总大小 ~330MB，不含 Redis 和 Langfuse）：
#   1. images/agent-runtime-1.1.0-amd64.tar.gz  (~281 MB)
#   2. images/bifrost-latest-amd64.tar.gz       (~50 MB)
#   3. images/SHA256SUMS
#   4. k8s/*.yaml + gateway/bifrost-config.json + scripts/*.sh + README.md
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
VERSION="${VERSION:-1.1.0}"
PKG_NAME="agent-runtime-server-k8s-amd64-v${VERSION}"
DIST_DIR="$ROOT_DIR/dist"
STAGE_DIR="$DIST_DIR/$PKG_NAME"

BIFROST_UPSTREAM="${BIFROST_UPSTREAM:-maximhq/bifrost:latest}"

mkdir -p "$DIST_DIR"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/images" "$STAGE_DIR/k8s" "$STAGE_DIR/gateway" "$STAGE_DIR/scripts"

echo "== 1/5 构建 agent-runtime-server (linux/amd64) 镜像 =="
docker buildx build \
  --platform linux/amd64 \
  --load \
  -t "agent-offline/agent-runtime-server:${VERSION}" \
  "$ROOT_DIR/runtime"

echo "== 2/5 构建离线加固版 Bifrost 网关 (linux/amd64，内置离线 pricing/model-parameters) =="
docker buildx build \
  --platform linux/amd64 \
  --load \
  -t "agent-offline/bifrost:latest" \
  "$ROOT_DIR/gateway"

echo "== 3/5 校验所有镜像架构均为 amd64 并导出为 .tar.gz =="
verify_and_save() {
  local img="$1"
  local out="$2"
  local arch
  arch="$(docker image inspect --format '{{.Architecture}}' "$img")"
  if [[ "$arch" != "amd64" ]]; then
    echo "[ERROR] 镜像 $img 架构为 $arch，预期 amd64！" >&2
    exit 1
  fi
  echo "  -> $img (arch=$arch) -> $(basename "$out")"
  docker save --platform linux/amd64 "$img" | gzip -6 > "$out"
}

verify_and_save "agent-offline/agent-runtime-server:${VERSION}" "$STAGE_DIR/images/agent-runtime-server-${VERSION}-amd64.tar.gz"
verify_and_save "agent-offline/bifrost:latest"            "$STAGE_DIR/images/bifrost-latest-amd64.tar.gz"

echo "== 4/5 生成镜像校验和并复制 K8s 清单与脚本 =="
(
  cd "$STAGE_DIR/images"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum *.tar.gz > SHA256SUMS
  else
    shasum -a 256 *.tar.gz > SHA256SUMS
  fi
)

cp "$ROOT_DIR"/k8s/*.yaml "$STAGE_DIR/k8s/"
cp "$ROOT_DIR/gateway/bifrost-config.json" "$STAGE_DIR/gateway/"
cp "$ROOT_DIR/scripts/load-images.sh" "$ROOT_DIR/scripts/deploy-k8s.sh" "$STAGE_DIR/scripts/"
chmod +x "$STAGE_DIR/scripts/"*.sh
cp "$ROOT_DIR/README.md" "$STAGE_DIR/"
if [[ -d "$ROOT_DIR/openapi" ]]; then
  mkdir -p "$STAGE_DIR/openapi"
  cp "$ROOT_DIR"/openapi/*.json "$STAGE_DIR/openapi/"
fi
if [[ -f "$ROOT_DIR/openapi.json" ]]; then
  cp "$ROOT_DIR/openapi.json" "$STAGE_DIR/"
fi

echo "== 5/5 打包最终离线安装包 =="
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
echo "[OK] amd64 离线部署安装包已生成："
ls -lh "$ARCHIVE_PATH" "${ARCHIVE_PATH}.sha256"
