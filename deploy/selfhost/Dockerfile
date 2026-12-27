# syntax=docker/dockerfile:1
# Setup and updates of the self-hosted package, see updater.mjs.
# docker build -f deploy/selfhost/Dockerfile --build-arg VERSION=1.2.3 .
FROM docker:29-cli AS docker

# Same base as the web app, so an installation loads it only once.
FROM node:22-alpine
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
ARG VERSION
ENV OPENFIBU_VERSION=$VERSION
WORKDIR /usr/local/lib/openfibu
COPY deploy/selfhost/setup.mjs deploy/selfhost/updater.mjs compose.selfhost.yaml ./
# The compose file of a release names exactly the images of this release.
RUN echo "$VERSION" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' \
  && sed -i "s#\(ghcr.io/vibelabsdotto/openfibu-[a-z]*\):latest#\1:$VERSION#" compose.selfhost.yaml \
  && ! grep -q 'openfibu-[a-z]*:latest' compose.selfhost.yaml \
  && printf '#!/bin/sh\nexec node /usr/local/lib/openfibu/updater.mjs request\n' > /usr/local/bin/update \
  && chmod +x /usr/local/bin/update
ENTRYPOINT ["node", "/usr/local/lib/openfibu/updater.mjs"]
CMD ["serve"]
