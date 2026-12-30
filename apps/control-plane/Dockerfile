# 控制面 BFF 离线镜像（轻量 Alpine，与 Agent 执行环境安全隔离）
FROM node:22.22.3-alpine AS base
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
RUN pnpm --filter @agent-runtime/control-plane... build \
 && pnpm --config.strict-peer-dependencies=false deploy --legacy --filter @agent-runtime/control-plane --prod /prod/app

FROM node:22.22.3-alpine AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    AGENT_CONTROL_PLANE_STANDALONE=true \
    APOLLO_ENABLED=false
RUN mkdir -p /data && chown -R node:node /data
WORKDIR /app
COPY --from=build --chown=node:node /prod/app ./
USER node
EXPOSE 8080
CMD ["node", "--require", "@nova-cbb/observability/register", "dist/main.js"]
