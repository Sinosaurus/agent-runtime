#!/usr/bin/env bash
set -euo pipefail

# 只读采集单个异常 Pod 的关键排查信息
# 用法: ./collect-pod-info.sh <namespace> <pod-name>

NAMESPACE="${1:-default}"
POD_NAME="${2:-}"

if [[ -z "$POD_NAME" ]]; then
  echo "用法: $0 <namespace> <pod-name>" >&2
  exit 1
fi

echo "=== Pod 状态 ==="
kubectl get pod "$POD_NAME" -n "$NAMESPACE" -o wide

echo ""
echo "=== 最近事件 ==="
kubectl describe pod "$POD_NAME" -n "$NAMESPACE" | sed -n '/^Events:/,$p'

echo ""
echo "=== 最近 50 行日志 ==="
kubectl logs "$POD_NAME" -n "$NAMESPACE" --tail=50 || true

echo ""
echo "=== 上一次崩溃日志（如有） ==="
kubectl logs "$POD_NAME" -n "$NAMESPACE" --previous --tail=50 2>/dev/null || echo "无上一次崩溃日志"
