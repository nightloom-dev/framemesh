# Fiber node fnn v0.10.1 from the official release archive of nervosnetwork/fiber.
# The archive is checked against the sha256 that the release publishes; a mismatch fails the build.
# The archive holds fnn, fnn-cli and config/ at its top level (release workflow, package-release.sh at the tag).
FROM debian:bookworm-slim AS fetch
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/fnn.tar.gz \
      https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-linux-portable.tar.gz \
    && echo "a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7  /tmp/fnn.tar.gz" | sha256sum -c - \
    && mkdir /out \
    && tar -xzf /tmp/fnn.tar.gz -C /out fnn fnn-cli

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin fnn \
    && mkdir /fiber && chown fnn:fnn /fiber
COPY --from=fetch /out/fnn /out/fnn-cli /usr/local/bin/
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh
USER fnn
WORKDIR /fiber
VOLUME ["/fiber"]
# 8227 JSON-RPC (internal networks only), 8228 p2p; neither is published to the host.
EXPOSE 8227 8228
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
