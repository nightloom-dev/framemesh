# FrameMesh stand: first build and start on the server

Everything runs from the repository root of the server, one Compose project (`infra/docker-compose.yml`). Network
layout, addresses and key handling are described in `docs/modules/infra.md`; the channel script in
`docs/modules/infra-channels.md`. First built and started on a server on 2026-12-14 (measurements at the end).

Profiles: no profile = five Fiber nodes + Caddy; `setup` = the one-off channel setup; `app` = coordinator, workers, web.
Shorthand used below: `dc() { docker compose -f infra/docker-compose.yml --env-file .env "$@"; }`

## Clock

Clock synchronisation (NTP) is required on the stand: an honest worker is refused when its node's clock runs more than 300 s ahead of the coordinator (the invoice then looks created in the future, `MAX_INVOICE_FUTURE_S`).
A node clock far behind is refused too: an invoice is refused when less than 600 s of its expiry are left by the coordinator's clock (about 3000 s behind with the default expiry of 3600 s).

## What a person must provide

- A server with Docker Compose v2. The limits in the compose file sum to 9 GiB and 8 CPUs (coordinator 3 GiB / 2 CPUs,
  each worker 2 GiB / 2 CPUs); measured use is far lower (see the end): the first install ran on 2 CPUs and 4 GiB
  shared with other services, with the limits lowered in a local override file. About 5.5 GB of disk for the images,
  build cache not counted.
  Check that the private range `10.77.0.0/16` does not overlap the provider's network (`ip route`).
- A domain whose A record points to the server (`FRAMEMESH_DOMAIN`); ports 80 and 443 free (Caddy gets the certificate).
- Five CKB key files (`ckb/key`, 64 hex characters, no `0x`, no newline), one per node, and five passwords.
  Create them yourself; the repository never makes or stores keys. Back up `ckb/key` together with `fiber/sk`.
- Testnet CKB on the five node funding addresses (printed by `funding-address.ts`, step 4): about 1002 CKB for Artist and Hub,
  about 101 CKB for each of W1..W3, plus a spare ~61 CKB cell each (amounts in `docs/modules/infra-channels.md`).
- Three different worker tokens, 16 or more printable characters each, no spaces.

## Steps

1. `cp .env.example .env && chmod 600 .env`, then fill: `FRAMEMESH_DOMAIN`, `FNN_*_KEY_PASSWORD` (five),
   `WORKER_W1_TOKEN`, `WORKER_W2_TOKEN`, `WORKER_W3_TOKEN`, `STAND_UID`/`STAND_GID` (`id -u`, `id -g`),
   `PRICE_PER_FRAME_SHANNONS`, `MAX_FEE_SHANNONS`, `CHANNEL_ARTIST_HUB_SHANNONS`, `CHANNEL_HUB_WORKER_SHANNONS`.
   Leave `FNN_*_RPC`, `FNN_*_P2P`, `CADDY_*` empty (defaults are the compose addresses). Never paste `docker compose config`
   output of the real `.env` anywhere: it prints the values.
2. `mkdir -m 0755 infra/net` (owned by `STAND_UID`; the channel setup writes `network.json` there and the coordinator reads that directory read-only).
3. Node data directories, one per node, owned by uid 10001 (command and rules in `docs/modules/infra.md`, the section on
   starting the stand on a server); put each `ckb/key` in, `chown 10001:10001`, `chmod 600`.
4. `dc config -q` (must print nothing), then build the node image once and start nodes and Caddy:
   `dc build fnn-artist && dc up -d`. The five nodes share one image tag: `dc up -d --build` builds it five times in
   parallel and can fail with `image "framemesh-fnn:0.10.1": already exists`.
   Wait until `dc ps` shows the five `fnn-*` containers `healthy`.
5. Fund the five nodes with testnet CKB; only a person sends coins. The node's own `info` gives a lock script, not an
   address, so print the `ckt1...` address of each funding lock (one read-only `node_info` call, no key read), using the
   one-off container, which sees all five RPC addresses (its first run builds the coordinator image, 2 to 3 minutes):
   `dc --profile setup run --rm channels node packages/fnn/scripts/funding-address.ts http://10.77.1.2:8227`
   and the same with `http://10.77.2.2:8227` (hub), `10.77.3.2` (w1), `10.77.4.2` (w2), `10.77.5.2` (w3).
   Wait for the transactions to confirm.
6. Open the channels (one-off, writes `infra/net/network.json` on the host, runs as `STAND_UID`):
   `dc --profile setup run --rm channels`. It takes minutes (waits for `ChannelReady`); on failure it prints one line.
   Running it again opens nothing that already exists. Do not run two at once. Check: `ls -l infra/net/network.json`.
7. Build the two remaining images (one service per image, for the same reason as in step 4; the coordinator image
   exists since step 5) and start coordinator,
   workers and web: `dc --profile app build worker-1 web && dc --profile app up -d`.
   The coordinator refuses to start without `infra/net/network.json`; workers wait for the coordinator process to start (not to be healthy: `/api/health` answers 503 until all three workers are connected, and the compose healthchecks only check that it answers) and reconnect on their own.
8. Checks:
   - `dc ps`: everything `healthy`; `dc logs coordinator` has no error line.
   - Coordinator health: `dc exec coordinator node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>r.json()).then(console.log)"`
     and from outside `curl -fsS https://$FRAMEMESH_DOMAIN/api/health`.
   - Node RPC closed from outside: `ss -tlnp | grep -E ':(8227|8228)\b'` prints nothing on the host, and from another
     machine `nc -zv <server address> 8227` and `8228` fail. Only 80 and 443 are open (`ss -tlnp`, `docker ps` PORTS column).
   - Workers have no route out: `dc exec worker-1 node -e "fetch('https://example.com',{signal:AbortSignal.timeout(4000)}).then(()=>console.log('REACHABLE'),()=>console.log('blocked'))"` prints `blocked`.

## Data

- Replay recordings (`REPLAY_DIR`) are in the named volume `replays`, uploaded scenes (`UPLOAD_DIR`) in `uploads`.
  Copy the recordings out: `dc cp coordinator:/var/lib/framemesh/replays ./replays`.
- `infra/net/network.json` is on the host and is mounted read-only into the coordinator; it is not in git.

## Update after a pull

`git pull`, then rebuild one service per image and restart what changed:
`dc --profile app --profile setup build fnn-artist coordinator worker-1 web && dc --profile app up -d`.
The channels and `infra/net/network.json` stay; the channel setup is not run again. `infra/Caddyfile` and the node
configs are mounted as single files: if one of them changed, restart its container (`dc restart caddy`).

## First build on a server (2026-12-14)

Built and started on a shared server with 2 CPUs and 3.9 GiB of RAM (Docker Compose v2, Pudge testnet), with lower
limits in a local override file (coordinator 640 MiB, each worker 448 MiB, each node 160 MiB, swap allowed) and the
compose Caddy replaced by the server's own reverse proxy.

- Images: fnn 234 MB, coordinator 2.65 GB (129 s), worker 2.3 GB (98 s), web 159 MB (24 s). Blender and Node start with
  a read-only root and a tmpfs `/tmp`; the `npm ci` of the workspaces and the Debian packages for Blender install.
- `funding-address.ts` prints working addresses against a real node (the nodes were funded through them).
- Memory at rest: nodes 43 to 65 MiB each, coordinator 63 MiB, workers 36 to 45 MiB each, web 10 MiB: about 470 MiB for
  the stand.
- Jobs of `neon-fiber-crystal` on 2 CPUs, every frame verified and paid through the channels. 8 frames: 52 s,
  coordinator peak 492 MiB (reference renders run inside it), workers 155 to 173 MiB. 24 frames: 135 s, coordinator
  peak 448 MiB, worker peak 233 MiB, load average up to 6. Nothing was killed for memory in these two runs.
- `docker cp` into the coordinator fails (read-only root, `/tmp` is a tmpfs): pass a script on standard input,
  `dc --profile app exec -T coordinator node --input-type=module - < script.mjs`.

Still not checked: ffmpeg and the `debian:bookworm-slim` / `node:22-bookworm-slim` tags are not pinned by digest; the
compose Caddy with its own certificate (the first server used another proxy); the limits of the compose file on a
server of the stated size.
