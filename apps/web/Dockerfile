# Web: the Studio (Vite build) served as static files by Caddy on port 80 (SPEC 8). /api and /ws are proxied by the
# Caddy of the stand, not here. Build context: the repository root (docker build -f apps/web/Dockerfile .).
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages packages
COPY apps/web apps/web
# vite.config.ts reads the Blender add-on from ../../addon and puts it into dist.
COPY addon addon
# Dev dependencies (vite, typescript) are needed to build. Workspace packages export TS sources (ADR-0003).
RUN npm ci --ignore-scripts -w @framemesh/web --include-workspace-root
RUN npm run build -w @framemesh/web

FROM caddy:2-alpine
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
# Port 80 as an unprivileged user: Docker sets net.ipv4.ip_unprivileged_port_start=0 in the container.
USER 10001:10001
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:80/ || exit 1
