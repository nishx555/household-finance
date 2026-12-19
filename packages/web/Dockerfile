# Multi-arch: node:22-slim ships linux/amd64 (NAS) and linux/arm64 (dev Mac).
# Build context is the repo root so the npm workspaces resolve.
FROM node:22-slim AS base
WORKDIR /app

FROM base AS build
# The Next /api reverse-proxy target is baked at build (rewrites are evaluated
# at build time). Default to the compose 'api' service; override with
# --build-arg API_PROXY_TARGET=... for other deployments.
ARG API_PROXY_TARGET=http://api:3001
ENV API_PROXY_TARGET=$API_PROXY_TARGET
COPY package.json package-lock.json ./
COPY tsconfig.base.json ./
COPY packages/db/package.json packages/db/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/
RUN npm ci
COPY packages/db packages/db
COPY packages/web packages/web
RUN npm run build --workspace packages/web

FROM base AS runtime
ENV NODE_ENV=production
# Next.js standalone output bundles only what the server needs.
COPY --from=build /app/packages/web/.next/standalone ./
COPY --from=build /app/packages/web/.next/static ./packages/web/.next/static
COPY --from=build /app/packages/web/public ./packages/web/public
EXPOSE 3000
CMD ["node", "packages/web/server.js"]
