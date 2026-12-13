# Multi-stage offline-ready Dockerfile for Agent Runtime (linux/amd64)

FROM node:22-bookworm-slim AS builder
WORKDIR /build

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

# 离线内网常用工具一次性打齐（Agent Bash/代码分析工具依赖）
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      jq \
      python3 \
      ripgrep \
      tini \
    && rm -rf /var/lib/apt/lists/*

# 创建非 root 运行用户（K8s 安全基线）
RUN groupadd -g 10001 agent && useradd -u 10001 -g 10001 -m -s /bin/bash agent

WORKDIR /app
COPY --from=builder --chown=agent:agent /build/package.json ./package.json
COPY --from=builder --chown=agent:agent /build/node_modules ./node_modules
COPY --from=builder --chown=agent:agent /build/dist ./dist

# 预置数据目录、配置目录与跳过首次登录引导的 ~/.claude.json
RUN mkdir -p /data/workspaces /data/claude-config /etc/agent-runtime \
    && echo '{"hasCompletedOnboarding":true}' > /home/agent/.claude.json \
    && echo '{"hasCompletedOnboarding":true}' > /data/claude-config/.claude.json \
    && chown -R agent:agent /data /home/agent /etc/agent-runtime

USER agent

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    AGENT_DATA_DIR=/data \
    CLAUDE_CONFIG_DIR=/data/claude-config \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    DISABLE_AUTOUPDATER=1 \
    DISABLE_TELEMETRY=1 \
    DISABLE_ERROR_REPORTING=1

EXPOSE 8080

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
