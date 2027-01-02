# 智能体执行内核离线镜像（linux/amd64，Debian Bookworm + 内网常用 CLI 工具链）
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts/require-pnpm.mjs scripts/require-pnpm.mjs
COPY apps/control-plane/package.json apps/control-plane/package.json
COPY apps/runtime/package.json apps/runtime/package.json
COPY apps/console/package.json apps/console/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/logger/package.json packages/logger/package.json
COPY packages/observability/package.json packages/observability/package.json
COPY packages/platform-http/package.json packages/platform-http/package.json
COPY packages/service-clients/package.json packages/service-clients/package.json
RUN --mount=type=cache,id=pnpm,target=/app/.pnpm-store pnpm install --frozen-lockfile

FROM dependencies AS build
COPY . .
RUN pnpm --filter @agent-runtime/runtime... build \
 && pnpm --config.strict-peer-dependencies=false deploy --legacy --filter @agent-runtime/runtime --prod /prod/runtime

FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      jq \
      python3 \
      ripgrep \
      tini \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd -g 10001 agent && useradd -u 10001 -g 10001 -m -s /bin/bash agent

WORKDIR /app
COPY --from=build --chown=agent:agent /prod/runtime ./
COPY --chown=agent:agent apps/runtime/seed /app/seed
COPY --chown=agent:agent apps/runtime/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p /data/workspaces /data/claude-config /data/agents /etc/agent-runtime \
 && echo '{"hasCompletedOnboarding":true}' > /home/agent/.claude.json \
 && echo '{"hasCompletedOnboarding":true}' > /data/claude-config/.claude.json \
 && chown -R agent:agent /data /home/agent /etc/agent-runtime /app/seed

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
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]
