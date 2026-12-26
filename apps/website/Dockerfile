# Build context: repository root. Coolify path: /apps/website/Dockerfile.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/website/package.json apps/website/package.json
COPY apps/docs/package.json apps/docs/package.json

FROM deps AS build
RUN npm ci --workspace apps/website --workspace apps/docs --no-audit --no-fund
COPY docs/user ./docs/user
COPY apps/docs ./apps/docs
COPY apps/website ./apps/website
ARG NEXT_PUBLIC_OPENPANEL_CLIENT_ID
RUN npm run build --workspace apps/website

FROM deps AS runtime-deps
RUN npm ci --workspace apps/website --omit=dev --no-audit --no-fund

FROM node:24-alpine AS runner
RUN apk add --no-cache curl
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /app/apps/website/dist ./dist
COPY apps/website/server.mjs apps/website/http.mjs ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=3s CMD curl -fsS http://127.0.0.1:3000/ >/dev/null || exit 1
CMD ["node", "server.mjs"]
