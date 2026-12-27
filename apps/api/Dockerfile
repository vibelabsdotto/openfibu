# syntax=docker/dockerfile:1
# Build context: repo root (Coolify: base_directory "/", dockerfile
# location "/apps/api/Dockerfile").
#
# Debian and Node 26: ERiC, the library of the tax authorities, needs glibc and
# is called through node:ffi. It is never part of this image, see deploy/README.md.

FROM node:26-trixie-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/cli/package.json apps/cli/package.json
RUN npm ci --workspace apps/api

FROM deps AS build
COPY apps/api/nest-cli.json apps/api/tsconfig.json apps/api/tsconfig.build.json apps/api/
COPY apps/api/src apps/api/src
COPY apps/api/assets apps/api/assets
COPY apps/api/scripts apps/api/scripts
COPY apps/api/drizzle apps/api/drizzle
COPY apps/api/drizzle-fresh apps/api/drizzle-fresh
COPY apps/api/vendor/lib-fints apps/api/vendor/lib-fints
RUN npm run build --workspace apps/api

FROM deps AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
RUN npm ci --omit=dev --workspace apps/api \
  && npm cache clean --force
# npm may hoist everything to the root — keep the workspace dir present so
# the COPY below never fails (require() resolves via /app/node_modules).
RUN mkdir -p /app/apps/api/node_modules

FROM node:26-trixie-slim AS invoice-tools
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && rm -rf /var/lib/apt/lists/*
# Official releases, pinned to their published SHA-256 digests. Fail the
# image build rather than shipping an absent or unchecked validator.
RUN mkdir -p /opt/kosit/config \
    && curl --fail --location --retry 3 https://github.com/itplr-kosit/validator/releases/download/v1.6.3/validator-1.6.3-standalone.jar -o /opt/kosit/validator.jar \
    && printf '%s  %s\n' '799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9' '/opt/kosit/validator.jar' | sha256sum -c -
RUN curl --fail --location --retry 3 https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/v2026-01-31/xrechnung-3.0.2-validator-configuration-2026-01-31.zip -o /tmp/xrechnung.zip \
    && printf '%s  %s\n' '6a5a5911a421b25fbc423f62f93f894df7b236f5d73ca4f84bb222a945082704' '/tmp/xrechnung.zip' | sha256sum -c - \
    && unzip -q /tmp/xrechnung.zip -d /opt/kosit/config \
    && test -s /opt/kosit/config/scenarios.xml \
    && rm /tmp/xrechnung.zip

FROM node:26-trixie-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates tini tzdata openjdk-21-jre-headless poppler-utils libxml2-utils \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3100 \
    KOSIT_VALIDATOR_JAR=/opt/kosit/validator.jar \
    KOSIT_SCENARIOS=/opt/kosit/config/scenarios.xml \
    KOSIT_RESOURCE_DIR=/opt/kosit/config \
    PDFDETACH_BIN=/usr/bin/pdfdetach \
    XMLLINT_BIN=/usr/bin/xmllint
WORKDIR /app
COPY --from=invoice-tools /opt/kosit /opt/kosit
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=prod-deps --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /app/apps/api/assets ./apps/api/assets
COPY --from=build --chown=node:node /app/apps/api/drizzle ./apps/api/drizzle
COPY --from=build --chown=node:node /app/apps/api/drizzle-fresh ./apps/api/drizzle-fresh
COPY --from=build --chown=node:node /app/apps/api/vendor/lib-fints ./apps/api/vendor/lib-fints
COPY --from=build --chown=node:node /app/apps/api/scripts/fints/verify-build.mjs ./apps/api/scripts/fints/verify-build.mjs
# Seed JSONs ride into dist/seed (nest asset-copy is unreliable) — the
# DatabaseService resolves src/seed via cwd first, dist/seed as fallback.
COPY --from=build --chown=node:node /app/apps/api/src/seed ./apps/api/dist/seed
# Uploads live on persistent storage (CONTRACT §7: /data).
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
# Exercise the production CJS/ESM boundary and offline dialog with production
# dependencies only. The build must not contact a bank or require credentials.
RUN --network=none node apps/api/scripts/fints/verify-build.mjs apps/api/dist/src/banking/fints/index.js
VOLUME ["/data"]
# The release this image belongs to; empty when you build it yourself.
ARG VERSION
ENV OPENFIBU_VERSION=$VERSION
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT||3100}/health`).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# The first process of a container ignores SIGTERM unless it handles it, and the
# API cannot while it still starts. Docker would wait and then kill it.
ENTRYPOINT ["tini", "--"]
CMD ["node", "apps/api/dist/src/main.js"]
