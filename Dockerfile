FROM node:22.23.5-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY client/package.json client/
COPY server/package.json server/
COPY shared/package.json shared/
RUN npm ci --include=dev --workspace=@campusbus/server --workspace=@campusbus/shared
COPY . .
ARG RENDER_GIT_COMMIT
RUN test -n "$RENDER_GIT_COMMIT" && npm run build:api && npm prune --omit=dev --workspace=@campusbus/server --workspace=@campusbus/shared

FROM node:22.23.5-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NODE_OPTIONS="--max-old-space-size=32 --max-semi-space-size=1"
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/migrations server/migrations
COPY server/package.json server/
COPY --from=build /app/shared/dist shared/dist
COPY shared/package.json shared/
COPY package.json ./
COPY scripts/verify-runtime-isolation.mjs scripts/
RUN chmod -R a+rX,go-w /app && node scripts/verify-runtime-isolation.mjs
CMD ["npm","start"]
