# syntax=docker/dockerfile:1
# Build-Kontext: Repo-Root (Contract §7)
#   docker build -f apps/web/Dockerfile -t vibeaccounting-web .

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
# weitere Workspace-Manifeste, damit npm ci den Lockfile konsistent aufloest
# (alle Lanes landen vor dem Image-Build auf main)
COPY apps/api/package.json apps/api/package.json
COPY apps/cli/package.json apps/cli/package.json
RUN npm ci
# npm hoistet je nach Tree alles ins Root — COPY unten braucht das Verzeichnis.
RUN mkdir -p /app/apps/web/node_modules

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# npm workspaces hoisten NICHT jede Dep ins Root — workspace-lokale Pakete
# muessen mitkopiert werden.
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY package.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/cli/package.json apps/cli/package.json
COPY apps/web ./apps/web
# Rewrites capture API_URL at build time; runtime SSR must use the same origin.
# Require an explicit internal HTTP(S) origin, not the web proxy itself.
ARG API_URL
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WEB_URL
ENV API_URL=$API_URL \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_WEB_URL=$NEXT_PUBLIC_WEB_URL
RUN test -n "$API_URL" && node -e 'const u = new URL(process.env.API_URL); if (!["http:","https:"].includes(u.protocol) || u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw new Error("API_URL must be an HTTP(S) origin without credentials, path, query or fragment");'
RUN npm run build --workspace apps/web

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
# Next standalone output (Monorepo: server.js liegt unter apps/web/)
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
USER nextjs
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
