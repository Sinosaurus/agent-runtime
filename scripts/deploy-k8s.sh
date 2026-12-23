#!/usr/bin/env bash
# 内网 K8s 一键渲染镜像仓库地址并部署两个 Pod（单 Pod 单 YAML，全部 ConfigMap，无 Secret / 无 Ingress，ClusterIP:8080）
# 用法：
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --dry-run
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
K8S_DIR="$PKG_ROOT/k8s"
NAMESPACE="${NAMESPACE:-agent-platform}"

REGISTRY=""
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --registry) REGISTRY="${2:?missing registry}"; shift 2 ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help)
      sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'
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

if grep -q "CHANGEME" "$K8S_DIR"/*.yaml; then
  echo "[WARN] 检测到 k8s/*.yaml 中仍包含 CHANGEME 占位符，请先修改对应 ConfigMap 中的模型地址/Key/Langfuse 参数。"
fi

RENDER_DIR="$(mktemp -d)"
trap 'rm -rf "$RENDER_DIR"' EXIT

for f in "$K8S_DIR"/*.yaml; do
  base="$(basename "$f")"
  sed "s|__REGISTRY__|$REGISTRY|g" "$f" > "$RENDER_DIR/$base"
done

echo "== 确保 Namespace 存在 ($NAMESPACE) =="
if [[ "$DRY_RUN" == "true" ]]; then
  kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply --dry-run=client -f -
  kubectl apply --dry-run=client -f "$RENDER_DIR"
else
  kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -
  echo "== 应用单 Pod K8s 清单 (registry=$REGISTRY) =="
  kubectl apply -f "$RENDER_DIR"
  echo ""
  echo "== 等待核心 Deployment 就绪 =="
  kubectl -n "$NAMESPACE" rollout status deployment/bifrost-gateway --timeout=180s
  kubectl -n "$NAMESPACE" rollout status deployment/agent-runtime-server --timeout=180s
  echo ""
  kubectl -n "$NAMESPACE" get pods,svc
fi
