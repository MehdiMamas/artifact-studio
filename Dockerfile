# syntax=docker/dockerfile:1
# Self-hosted image: `studio server` on the pinned render engine (the same Playwright image CI renders in).
ARG ENGINE_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble-amd64@sha256:766137e2d9caad4744187e53cdc89320ba6f2eb57cff097374020944b44dd0a9

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY schema ./schema
RUN npm run build && npm prune --omit=dev

FROM ${ENGINE_IMAGE} AS runtime
ENV NODE_ENV=production \
    STUDIO_ENGINE=playwright-v1.65.1-noble-amd64@sha256:766137e2d9caad4744187e53cdc89320ba6f2eb57cff097374020944b44dd0a9 \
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
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
VOLUME /data
EXPOSE 7420
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7420/healthz').then(r=>r.json()).then(j=>process.exit(j.ok?0:1),()=>process.exit(1))"
# 0.0.0.0 inside the container; compose publishes it on 127.0.0.1 only.
CMD ["node", "dist/cli/index.js", "server", "--host", "0.0.0.0", "--port", "7420", "--data", "/data"]
