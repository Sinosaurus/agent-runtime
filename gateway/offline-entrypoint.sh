#!/bin/sh
set -e

APP_DIR="${APP_DIR:-/app/data}"
mkdir -p "$APP_DIR" 2>/dev/null || true

# K8s 挂载空 PVC 时，自动释放预置的离线 config.json（指向本地 file:///opt/bifrost/*.json）
if [ ! -f "$APP_DIR/config.json" ] && [ -f /opt/bifrost/default-config.json ]; then
  cp /opt/bifrost/default-config.json "$APP_DIR/config.json"
fi

exec /app/docker-entrypoint.sh "$@"
