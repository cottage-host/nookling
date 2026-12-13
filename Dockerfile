# syntax=docker/dockerfile:1
FROM node:26-alpine AS build
WORKDIR /app
RUN npm install -g corepack@latest && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/widget/package.json apps/widget/
RUN pnpm install --frozen-lockfile
COPY apps apps
RUN pnpm build && pnpm --filter @nookling/server deploy --prod --legacy /out/server

FROM node:26-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data WEB_DIST=/app/web WIDGET_DIST=/app/widget
WORKDIR /app/server
COPY --from=build /out/server /app/server
COPY --from=build /app/apps/server/dist /app/server/dist
COPY --from=build /app/apps/server/drizzle /app/server/drizzle
COPY --from=build /app/apps/server/src/static /app/server/src/static
COPY --from=build /app/apps/web/dist /app/web
COPY --from=build /app/apps/widget/dist /app/widget
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/index.js"]
