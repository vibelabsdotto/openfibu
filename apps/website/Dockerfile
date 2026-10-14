# syntax=docker/dockerfile:1
# Build context: repository root. Coolify Dockerfile path: /apps/website/Dockerfile.
# docker build -f apps/website/Dockerfile -t openfibu-website .
# Optional build args NEXT_PUBLIC_UMAMI_SRC and NEXT_PUBLIC_UMAMI_WEBSITE_ID enable Umami.
# Without both, the image serves no tracking script.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/website/package.json apps/website/package.json
RUN npm ci
# Next, React and a few tools are workspace-local; keep the COPY valid when hoisted.
RUN mkdir -p /app/apps/website/node_modules

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/website/node_modules ./apps/website/node_modules
COPY package.json ./
COPY apps/website ./apps/website
ARG NEXT_PUBLIC_UMAMI_SRC
ARG NEXT_PUBLIC_UMAMI_WEBSITE_ID
ENV NEXT_PUBLIC_UMAMI_SRC=$NEXT_PUBLIC_UMAMI_SRC \
    NEXT_PUBLIC_UMAMI_WEBSITE_ID=$NEXT_PUBLIC_UMAMI_WEBSITE_ID
RUN npm run build --workspace apps/website
RUN mkdir -p /app/apps/website/public

FROM node:22-alpine AS runner
WORKDIR /app
# Coolify healthchecks the container with curl; Alpine ships without it.
RUN apk add --no-cache curl
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
# Monorepo standalone output includes apps/website/server.js and traced dependencies.
COPY --from=build --chown=nextjs:nodejs /app/apps/website/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/apps/website/.next/static ./apps/website/.next/static
COPY --from=build --chown=nextjs:nodejs /app/apps/website/public ./apps/website/public
USER nextjs
EXPOSE 3000
CMD ["node", "apps/website/server.js"]
