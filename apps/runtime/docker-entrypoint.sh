#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${AGENT_DATA_DIR:-/data}"
AGENTS_DIR="${AGENTS_DIR:-$DATA_DIR/agents}"
SEED_AGENTS_DIR="/app/seed/agents"

mkdir -p "$DATA_DIR/workspaces" "$DATA_DIR/claude-config" "$AGENTS_DIR"

# 若 PVC 挂载覆盖了 /data，启动时自动补齐镜像内置的种子智能体（不覆盖已有同名配置）
if [ -d "$SEED_AGENTS_DIR" ]; then
  for agent_src in "$SEED_AGENTS_DIR"/*; do
    [ -d "$agent_src" ] && [ -f "$agent_src/agent.json" ] || continue
    agent_name="$(basename "$agent_src")"
    if [ ! -e "$AGENTS_DIR/$agent_name" ]; then
      cp -R "$agent_src" "$AGENTS_DIR/$agent_name"
    fi
  done
fi

if [ ! -f "$DATA_DIR/claude-config/.claude.json" ]; then
  echo '{"hasCompletedOnboarding":true}' > "$DATA_DIR/claude-config/.claude.json"
fi

exec "$@"
