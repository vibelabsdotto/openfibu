# syntax=docker/dockerfile:1
# Build context: repository root. External Dockerfile path stays /apps/web/Dockerfile.
# docker build -f apps/web/Dockerfile --build-arg API_URL=http://api-service:3100 -t openfibu-web .

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Install the four application workspaces; the separate website is not an image input.
COPY apps/api/package.json apps/api/package.json
COPY apps/cli/package.json apps/cli/package.json
COPY apps/legacy/package.json apps/legacy/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci
# Some dependencies are workspace-local; an empty directory is valid when hoisted.
RUN mkdir -p /app/apps/web/node_modules

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY package.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/cli/package.json apps/cli/package.json
COPY apps/legacy/package.json apps/legacy/package.json
COPY apps/web ./apps/web
# Rewrites capture API_URL at build time. SSR must use this same origin at runtime.
ARG API_URL
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WEB_URL
# Optional: own legal pages for self-hosted instances; empty keeps the defaults.
ARG NEXT_PUBLIC_IMPRINT_URL
ARG NEXT_PUBLIC_PRIVACY_URL
ENV API_URL=$API_URL \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_WEB_URL=$NEXT_PUBLIC_WEB_URL \
    NEXT_PUBLIC_IMPRINT_URL=$NEXT_PUBLIC_IMPRINT_URL \
    NEXT_PUBLIC_PRIVACY_URL=$NEXT_PUBLIC_PRIVACY_URL
RUN test -n "$API_URL" && node -e 'const u = new URL(process.env.API_URL); if (!["http:","https:"].includes(u.protocol) || u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw new Error("API_URL must be an HTTP(S) origin without credentials, path, query or fragment");'
RUN npm run build --workspace apps/web
# public is optional in the new app. Keep the runtime COPY valid with or without it.
RUN mkdir -p /app/apps/web/public

FROM node:22-alpine AS runner
WORKDIR /app
ARG API_URL
# Coolify healthchecks the container with curl; Alpine ships without it.
RUN apk add --no-cache curl
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    API_URL=$API_URL \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
# Monorepo standalone output includes apps/web/server.js and traced dependencies.
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
USER nextjs
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
