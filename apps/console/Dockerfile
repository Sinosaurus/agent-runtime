# Vue 3 + Element Plus 统一控制台离线镜像
FROM node:22.22.3-alpine AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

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

COPY apps/console apps/console
RUN pnpm --filter @agent-runtime/console build

FROM nginx:1.27-alpine AS runtime
COPY apps/console/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/console/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
