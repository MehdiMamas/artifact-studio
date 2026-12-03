# syntax=docker/dockerfile:1
# Self-hosted image: `studio server` on the pinned render engine (the same Playwright image CI renders in). linux/amd64 only.
# ENGINE_IMAGE is the single source of the engine digest: STUDIO_ENGINE is derived from it, and CI checks it equals the copies in .github/workflows.
ARG ENGINE_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble-amd64@sha256:766137e2d9caad4744187e53cdc89320ba6f2eb57cff097374020944b44dd0a9
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

FROM --platform=linux/amd64 ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY schema ./schema
RUN npm run build && npm prune --omit=dev

FROM --platform=linux/amd64 ${ENGINE_IMAGE} AS runtime
LABEL org.opencontainers.image.source="https://github.com/MehdiMamas/artifact-studio" \
      org.opencontainers.image.description="Review and compare versioned design artifacts: validates, renders with Chromium and PlantUML, serves a viewer." \
      org.opencontainers.image.licenses="MIT"
ARG ENGINE_IMAGE
# mcr.microsoft.com/playwright:<tag>@sha256:<digest>  becomes  playwright-<tag>@sha256:<digest>
ENV STUDIO_ENGINE=playwright-${ENGINE_IMAGE#*playwright:}
# HOME is on the writable /tmp so the root file system can be read-only.
ENV NODE_ENV=production \
    HOME=/tmp \
    STUDIO_DATA=/data \
    STUDIO_PLANTUML_JAR=/opt/plantuml.jar
# Node 24 from the official image (the engine image's own Node may differ); git for the mirrors, a JRE for PlantUML.
COPY --from=build /usr/local/bin/node /usr/local/bin/node
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends git ca-certificates default-jre-headless \
    && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:30a66b81a16127fd3ec560992f31964fe9ae3f1233c614ef4558a4558a21489e --chmod=644 \
    https://github.com/plantuml/plantuml/releases/download/v1.2026.10/plantuml-mit-1.2026.10.jar /opt/plantuml.jar
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/schema ./schema
# Only Chromium renders. Firefox and WebKit are removed so they cannot be launched; the base layers keep their size, so this does not shrink the image.
RUN find /ms-playwright -maxdepth 1 \( -name 'firefox-*' -o -name 'webkit-*' \) -exec rm -rf {} + \
    && mkdir /data && chown 1000:1000 /data
USER 1000:1000
VOLUME /data
EXPOSE 7420
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7420/healthz').then(r=>r.json()).then(j=>process.exit(j.ok?0:1),()=>process.exit(1))"
# 0.0.0.0 inside the container; compose publishes it on 127.0.0.1 only.
CMD ["node", "dist/cli/index.js", "server", "--host", "0.0.0.0", "--port", "7420", "--data", "/data"]
