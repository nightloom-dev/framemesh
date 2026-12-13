# Render worker: Node 22 plus Blender 4.5.17 from the official archive (SPEC 8.1, 8.2).
# Build context: the repository root (docker build -f apps/worker/Dockerfile .).
FROM debian:bookworm-slim AS fetch
ARG BLENDER_VERSION=4.5.17
ARG BLENDER_SHA256=b7d09d1aa7c346fed1e56390e815dbf1589d47324734fbad9e2007fe75ca0b8d
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/blender.tar.xz \
      https://download.blender.org/release/Blender4.5/blender-${BLENDER_VERSION}-linux-x64.tar.xz \
    && echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c - \
    && mkdir /out \
    && tar -xJf /tmp/blender.tar.xz -C /out --strip-components=1

FROM node:22-bookworm-slim
# Shared libraries the headless Blender binary links against.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libx11-6 libxext6 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin worker
COPY --from=fetch /out /opt/blender
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages packages
COPY apps apps
RUN npm ci --omit=dev --ignore-scripts -w @framemesh/worker --include-workspace-root
COPY scenes/*.blend /opt/framemesh/scenes/
ENV BLENDER_BIN=/opt/blender/blender SCENES_DIR=/opt/framemesh/scenes
USER worker
CMD ["node", "apps/worker/src/main.ts"]
