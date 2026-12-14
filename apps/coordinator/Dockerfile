# Coordinator: Node 22, Blender 4.5.17 and ffmpeg (SPEC 4.1, 8.2, 8.3). It runs the render entry of the worker
# package (reference frames and tiles in a child process), so the worker sources and the demo scenes are inside.
# It also carries the channel setup script (packages/fnn/scripts/setup-channels.ts, compose profile `setup`).
# Build context: the repository root (docker build -f apps/coordinator/Dockerfile .).
FROM debian:bookworm-slim AS fetch
# The sha256 below is the one apps/worker/Dockerfile pins (same archive). The build fails when it is empty or wrong.
ARG BLENDER_VERSION=4.5.17
ARG BLENDER_SHA256=b7d09d1aa7c346fed1e56390e815dbf1589d47324734fbad9e2007fe75ca0b8d
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    && rm -rf /var/lib/apt/lists/*
RUN test -n "${BLENDER_SHA256}" || { echo "BLENDER_SHA256 is empty" >&2; exit 1; }
RUN curl -fsSL -o /tmp/blender.tar.xz \
      https://download.blender.org/release/Blender4.5/blender-${BLENDER_VERSION}-linux-x64.tar.xz \
    && echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c - \
    && mkdir /out \
    && tar -xJf /tmp/blender.tar.xz -C /out --strip-components=1

FROM node:22-bookworm-slim
# Shared libraries of the headless Blender binary, plus ffmpeg from Debian (output.mp4).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libgl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libx11-6 libxext6 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin coordinator \
    # data directories exist in the image, so a named volume mounted on them starts owned by uid 10001
    && mkdir -p /var/lib/framemesh/replays /var/lib/framemesh/uploads /var/lib/framemesh/l1 \
    && chown -R coordinator:coordinator /var/lib/framemesh
COPY --from=fetch /out /opt/blender
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages packages
COPY apps apps
RUN npm ci --omit=dev --ignore-scripts -w @framemesh/coordinator -w @framemesh/worker --include-workspace-root
COPY scenes/*.blend /opt/framemesh/scenes/
ENV NODE_ENV=production \
    BLENDER_BIN=/opt/blender/blender \
    FFMPEG_BIN=/usr/bin/ffmpeg \
    SCENES_DIR=/opt/framemesh/scenes \
    RENDER_CLI=/app/apps/worker/src/render-cli.ts
USER coordinator
EXPOSE 8080
CMD ["node", "apps/coordinator/src/main.ts"]
