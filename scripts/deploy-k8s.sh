#!/usr/bin/env bash
# 内网 K8s 一键渲染镜像仓库地址并部署 agent-runtime + litellm-proxy
# 用法：
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --with-netpol
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --dry-run
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
K8S_DIR="$PKG_ROOT/k8s"

REGISTRY=""
WITH_NETPOL="false"
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --registry) REGISTRY="${2:?missing registry}"; shift 2 ;;
    --with-netpol) WITH_NETPOL="true"; shift ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help)
      sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$REGISTRY" ]]; then
  echo "[ERROR] 必须指定 --registry <内网镜像仓库前缀>，例如 harbor.internal.local/ai" >&2
  exit 1
fi
REGISTRY="${REGISTRY%/}"

if grep -q "CHANGEME" "$K8S_DIR/01-secrets.yaml"; then
  echo "[WARN] 检测到 k8s/01-secrets.yaml 中仍包含 CHANGEME 占位符！"
  echo "       请先修改内网模型地址/API Key 及已部署 Langfuse 的连接密钥后再用于生产。"
fi

RENDER_DIR="$(mktemp -d)"
trap 'rm -rf "$RENDER_DIR"' EXIT

for f in "$K8S_DIR"/*.yaml; do
  base="$(basename "$f")"
  if [[ "$WITH_NETPOL" != "true" && "$base" == "09-networkpolicy.yaml" ]]; then
    echo "  [skip] $base (如需启用请加 --with-netpol)"
    continue
  fi
  sed "s|__REGISTRY__|$REGISTRY|g" "$f" > "$RENDER_DIR/$base"
done

echo "== 应用 K8s 清单 (registry=$REGISTRY) =="
if [[ "$DRY_RUN" == "true" ]]; then
  kubectl apply --dry-run=client -f "$RENDER_DIR"
else
  kubectl apply -f "$RENDER_DIR"
  echo ""
  echo "== 等待核心 Deployment 就绪 =="
  kubectl -n agent-platform rollout status deployment/bifrost-gateway --timeout=180s
  kubectl -n agent-platform rollout status deployment/agent-runtime-server --timeout=180s
  echo ""
  kubectl -n agent-platform get pods,svc,ingress
fi
