# Multi-arch: node:22-slim ships linux/amd64 (NAS) and linux/arm64 (dev Mac).
# Build context is the repo root so the npm workspaces resolve.
FROM node:22-slim AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
COPY tsconfig.base.json ./
COPY packages/db/package.json packages/db/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/
RUN npm ci
COPY packages/db packages/db
COPY packages/api packages/api
RUN npm run build --workspace packages/api

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
WORKDIR /app/packages/api
EXPOSE 3001
# Run via tsx: the shared @finance/db workspace package is published as TypeScript
# source (its package "exports" point at src/*.ts with .js-extension imports), so
# plain `node dist/index.js` cannot resolve it. tsx runs the TS directly and maps
# the .js imports to their .ts siblings (the same resolver the dev command uses).
CMD ["npx", "tsx", "src/index.ts"]
