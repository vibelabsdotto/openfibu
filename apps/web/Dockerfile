# syntax=docker/dockerfile:1
# Build context: repository root. External Dockerfile path stays /apps/web/Dockerfile.
# docker build -f apps/web/Dockerfile --build-arg API_URL=http://api-service:3100 -t openfibu-web .

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
# fetch-retries covers failed requests; npm aborts when a download breaks midway.
# Another pass then reuses every package that is already in the npm cache.
RUN for attempt in 1 2 3; do \
      npm ci --workspace apps/web --omit=peer --no-fund --no-audit \
        --fetch-retries=5 --fetch-timeout=120000 --maxsockets=5 && exit 0; \
    done; exit 1
COPY apps/web ./apps/web
ARG API_URL=http://localhost:3120
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WEB_URL
# Optional: own legal pages for self-hosted instances; empty hides the links.
ARG NEXT_PUBLIC_IMPRINT_URL
ARG NEXT_PUBLIC_PRIVACY_URL
ENV API_URL=$API_URL \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_WEB_URL=$NEXT_PUBLIC_WEB_URL \
    NEXT_PUBLIC_IMPRINT_URL=$NEXT_PUBLIC_IMPRINT_URL \
    NEXT_PUBLIC_PRIVACY_URL=$NEXT_PUBLIC_PRIVACY_URL
RUN test -n "$API_URL" && node -e 'const u = new URL(process.env.API_URL); if (!["http:","https:"].includes(u.protocol) || u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw new Error("API_URL must be an HTTP(S) origin without credentials, path, query or fragment");'
RUN npm run build --workspace apps/web

FROM node:22-alpine AS runner
WORKDIR /app/apps/web
ARG API_URL=http://localhost:3120
RUN apk add --no-cache curl tini
ENV NODE_ENV=production API_URL=$API_URL PORT=3000 HOST=0.0.0.0 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK CMD curl -fsS http://127.0.0.1:3000/sign-in >/dev/null || exit 1
# The first process of a container ignores SIGTERM unless it handles it, and the
# server cannot while it still starts. Docker would wait and then kill it.
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/http.mjs"]
