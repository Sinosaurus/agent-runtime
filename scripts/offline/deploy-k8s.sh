#!/usr/bin/env bash
# 内网 K8s 一键渲染镜像仓库地址并部署智能体平台 5 个核心服务
# （agent-runtime-server / agent-control-plane / agent-console / bifrost-llm-gateway / mcp-hub）
# 不含 PG / Redis / MinIO / Langfuse / SSO（SSO 由 ../sso-docker-compose 独立部署）
# 用法：
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --namespace ai-agent
#   ./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --dry-run
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
K8S_DIR="$PKG_ROOT/k8s"
NAMESPACE="${NAMESPACE:-default}"

REGISTRY=""
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --registry) REGISTRY="${2:?missing registry}"; shift 2 ;;
    --namespace|-n) NAMESPACE="${2:?missing namespace}"; shift 2 ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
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
  echo "[WARN] 检测到 k8s/*.yaml 中仍包含 CHANGEME 占位符，请先修改对应 ConfigMap 中的模型地址/密钥与 SSO 配置。"
fi

RENDER_DIR="$(mktemp -d)"
trap 'rm -rf "$RENDER_DIR"' EXIT

for f in "$K8S_DIR"/*.yaml; do
  base="$(basename "$f")"
  sed \
    -e "s|__REGISTRY__|$REGISTRY|g" \
    -e "s|namespace: default|namespace: $NAMESPACE|g" \
    -e "s|\.default\.svc\.cluster\.local|.$NAMESPACE.svc.cluster.local|g" \
    "$f" > "$RENDER_DIR/$base"
done

echo "== 确保 Namespace 存在 ($NAMESPACE) =="
if [[ "$DRY_RUN" == "true" ]]; then
  kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply --dry-run=client -f -
  kubectl apply --dry-run=client -f "$RENDER_DIR"
else
  kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -
  echo "== 应用 K8s 清单 (namespace=$NAMESPACE, registry=$REGISTRY) =="
  kubectl apply -f "$RENDER_DIR"
  echo ""
  echo "== 等待 5 个核心 Deployment 就绪 =="
  for dep in bifrost-llm-gateway mcp-hub agent-runtime-server agent-control-plane agent-console; do
    kubectl -n "$NAMESPACE" rollout status "deployment/$dep" --timeout=180s
  done
  echo ""
  kubectl -n "$NAMESPACE" get pods,svc
fi
