#!/bin/sh
set -e

APP_DIR="${APP_DIR:-/app/data}"
mkdir -p "$APP_DIR" 2>/dev/null || true

# 优先使用 K8s ConfigMap 预置的 /etc/bifrost/config.json；否则回退镜像内默认离线配置
# 仅在 PVC 为空（首次启动）时写入，避免覆盖后续在 Web UI 中做的在线调整
if [ ! -f "$APP_DIR/config.json" ]; then
  if [ -f /etc/bifrost/config.json ]; then
    cp /etc/bifrost/config.json "$APP_DIR/config.json"
  elif [ -f /opt/bifrost/default-config.json ]; then
    cp /opt/bifrost/default-config.json "$APP_DIR/config.json"
  fi
fi

exec /app/docker-entrypoint.sh "$@"
