#!/usr/bin/env bash
# 内网离线环境使用：校验 SHA256、导入 K8s 平台 5 个 amd64 镜像并可选推送至内网镜像仓库 (Harbor)
# 说明：不含 PG / Redis / MinIO / Langfuse，SSO 镜像位于 ../sso-docker-compose/images/
# 用法：
#   ./scripts/load-images.sh --registry harbor.internal.local/ai --push
#   ./scripts/load-images.sh --registry harbor.internal.local/ai         # 仅 load & tag，不 push
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IMAGES_DIR="$PKG_ROOT/images"
VERSION="${VERSION:-2.0.0}"

REGISTRY=""
DO_PUSH="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --registry) REGISTRY="${2:?missing registry}"; shift 2 ;;
    --push) DO_PUSH="true"; shift ;;
    -h|--help)
      sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

echo "== 1/3 校验 K8s 离线镜像包完整性 (SHA256) =="
if [[ -f "$IMAGES_DIR/SHA256SUMS" ]]; then
  (
    cd "$IMAGES_DIR"
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum -c SHA256SUMS
    else
      shasum -a 256 -c SHA256SUMS
    fi
  )
else
  echo "[WARN] 未找到 SHA256SUMS，跳过校验"
fi

echo "== 2/3 导入 K8s 平台离线镜像 (linux/amd64) =="
declare -a LOADED_IMAGES=(
  "agent-runtime-server:${VERSION}"
  "agent-control-plane:${VERSION}"
  "agent-console:${VERSION}"
  "bifrost:latest"
  "mcphub:latest"
)

for tarfile in "$IMAGES_DIR"/*.tar.gz; do
  echo "  -> docker load: $(basename "$tarfile")"
  gzip -dc "$tarfile" | docker load
done

if [[ -n "$REGISTRY" ]]; then
  REGISTRY="${REGISTRY%/}"
  echo "== 3/3 重新打标签并推送至 $REGISTRY =="
  for img in "${LOADED_IMAGES[@]}"; do
    src="agent-offline/$img"
    dst="$REGISTRY/$img"
    echo "  -> docker tag $src $dst"
    docker tag "$src" "$dst"
    if [[ "$DO_PUSH" == "true" ]]; then
      echo "  -> docker push $dst"
      docker push "$dst"
    fi
  done
else
  echo "== 3/3 未指定 --registry，跳过 re-tag 与 push（本地镜像前缀为 agent-offline/）=="
fi

echo "[OK] K8s 平台镜像导入完成！"
