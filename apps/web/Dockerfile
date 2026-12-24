# syntax=docker/dockerfile:1
# Build context: repository root. External Dockerfile path stays /apps/web/Dockerfile.
# docker build -f apps/web/Dockerfile --build-arg API_URL=http://api-service:3100 -t openfibu-web .

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Resolve against the application manifests, install only web dependencies.
COPY apps/api/package.json apps/api/package.json
COPY apps/cli/package.json apps/cli/package.json
COPY apps/legacy/package.json apps/legacy/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace apps/web --no-fund --no-audit
COPY apps/web ./apps/web
ARG API_URL=http://localhost:3120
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

FROM node:22-alpine AS runner
WORKDIR /app/apps/web
ARG API_URL=http://localhost:3120
RUN apk add --no-cache curl
ENV NODE_ENV=production API_URL=$API_URL PORT=3000 HOST=0.0.0.0 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK CMD curl -fsS http://127.0.0.1:3000/sign-in >/dev/null || exit 1
CMD ["node", "dist/http.mjs"]
