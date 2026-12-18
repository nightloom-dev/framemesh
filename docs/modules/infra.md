# infra: compose stand

The whole stand runs on one server under Docker Compose: `infra/docker-compose.yml`. Five fnn nodes, Caddy, coordinator, `worker-1..3`, web (images `apps/*/Dockerfile`, context: repo root) and a one-shot `channels` make it up. First run and measurements (14.12) are in `infra/README.md`.

## What is in infra/

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | services, networks, volumes, healthcheck, log limits |
| `fnn/Dockerfile` | node image from the release archive `fnn_v0.10.1-x86_64-linux-portable.tar.gz` (nervosnetwork/fiber), sha256 pinned, build fails on mismatch |
| `fnn/entrypoint.sh` | starts `fnn -c <config> -d /fiber`; without a password or `ckb/key` it does not start; creates nothing |
| `fnn/config.hub.yml`, `fnn/config.leaf.yml` | `config/testnet/config.yml` of tag v0.10.1, edits marked `framemesh:`. Hub keeps the Pudge bootnodes; Artist and W1..W3 have none |
| `Caddyfile` | site `FRAMEMESH_DOMAIN`, HTTPS, `/api/*` and `/ws/jobs/*` to coordinator:8080, the rest to web:80; `/ws/worker` is not exposed |
| `apps/coordinator/test/infra-compose.test.ts` | parses `docker compose config` and checks files; in coordinator paths so root vitest picks it up |

## Networks: who sees whom

All networks except `ingress` and `egress` are `internal: true` (no way out). Subnets: 10.77.0.0/16, a /29 each, addresses set in compose.

| Network | Subnet | Members (address) |
| --- | --- | --- |
| `ingress` | auto | caddy (ports `CADDY_HTTP_PORT`=80, `CADDY_HTTPS_PORT`=443 and 443/udp; the only host ports) |
| `edge` | auto | caddy, web, coordinator |
| `egress` | auto | 5 nodes and coordinator: exit to CKB RPC and public Pudge nodes; `enable_icc: false`, members do not see each other |
| `rpc_artist` | 10.77.1.0/29 | fnn-artist .2, coordinator .3 |
| `rpc_hub` | 10.77.2.0/29 | fnn-hub .2, coordinator .3 |
| `rpc_w1`, `rpc_w2`, `rpc_w3` | 10.77.3.0/29, .4.0/29, .5.0/29 | fnn-wi .2, coordinator .3, worker-i .4 (worker's channel to coordinator) |
| `p2p_artist_hub` | 10.77.10.0/29 | fnn-artist .2, fnn-hub .3 |
| `p2p_hub_w1`, `_w2`, `_w3` | 10.77.11.0/29, .12.0/29, .13.0/29 | fnn-hub .2, fnn-wi .3 |

Node ports are not published to the host. No incoming outside connections are needed: Hub itself reaches the public Pudge node via `egress`.

### Node addresses (RPC port 8227, p2p 8228)

Nodes are dialed by static address, not service name: a name may resolve to an `egress` address, where container traffic is off. The channel script takes peers from these.

| Node | RPC | P2P |
| --- | --- | --- |
| fnn-artist | 10.77.1.2:8227 | 10.77.10.2:8228 (network with Hub) |
| fnn-hub | 10.77.2.2:8227 | 10.77.10.3:8228 (with Artist), 10.77.11.2, 10.77.12.2, 10.77.13.2 :8228 (with W1, W2, W3) |
| fnn-w1 | 10.77.3.2:8227 | 10.77.11.3:8228 |
| fnn-w2 | 10.77.4.2:8227 | 10.77.12.3:8228 |
| fnn-w3 | 10.77.5.2:8227 | 10.77.13.3:8228 |

Coordinator has address .3 on `rpc_*`, `worker-i` has .4 on `rpc_wi`. RPC listens only on its own address (`RPC_LISTENING_ADDR`, an env variable of fnn: `crates/fiber-lib/src/rpc/config.rs` of tag v0.10.1). The configs hold `127.0.0.1:8227`: without `rpc.biscuit_public_key` fnn refuses `0.0.0.0` or a public address and does not start. There is no token; 10.x is not public for fnn. `FNN_*_RPC` for coordinator and workers are set once in compose (block `x-rpc-url`).

## Keys and passwords: the operator puts them on the server

The repository does not create or store keys. From the v0.10.1 sources:

- Wallet key: `<data dir>/ckb/key`. Hex without `0x` (fnn rejects `0x`); on first start with a password the node encrypts it in place. If missing, the node stops with an error.
- Password: variable `FIBER_SECRET_KEY_PASSWORD`; without it no start. Never change or lose it after first start.
- `fiber/sk` (network identity, source of `node_id`) is created by the node if absent. Keep a copy with `ckb/key`, or `node_id` changes.
- Data dir: `$FNN_DATA_DIR/<artist|hub|w1|w2|w3>` (default `/srv/framemesh/fnn`), mounted at `/fiber`. The operator creates it, not compose.
- Owner at all levels: uid 10001 (user `fnn` in the image), mode `0700`, `ckb/key` `0600`. Nodes write there (`fiber/store`, `fiber/sk`).
- Passwords: `FNN_ARTIST_KEY_PASSWORD`, `FNN_HUB_KEY_PASSWORD`, `FNN_W1_KEY_PASSWORD`, `FNN_W2_KEY_PASSWORD`, `FNN_W3_KEY_PASSWORD` in `.env` at the repo root on the server (`chmod 600`). `.env` is in `.gitignore`, only `.env.example` is in git.
- `docker compose config` prints variable values; never paste its output made with a real `.env`.

## Running on the server (commands for the operator)

```
cp .env.example .env && chmod 600 .env        # fill in domain, data dir, five passwords
sudo install -d -m 0700 -o 10001 -g 10001 /srv/framemesh /srv/framemesh/fnn /srv/framemesh/fnn/{artist,hub,w1,w2,w3} /srv/framemesh/fnn/{artist,hub,w1,w2,w3}/ckb
# put each node's ckb/key (see above), chown 10001:10001, chmod 600
docker compose -f infra/docker-compose.yml --env-file .env config -q
docker compose -f infra/docker-compose.yml --env-file .env build fnn-artist   # one service per image
docker compose -f infra/docker-compose.yml --env-file .env up -d   # nodes and Caddy
docker compose -f infra/docker-compose.yml --env-file .env --profile setup run --rm channels  # channels, writes infra/net/network.json (nodes funded; addresses: `packages/fnn/scripts/funding-address.ts`, see README)
docker compose -f infra/docker-compose.yml --env-file .env --profile app build worker-1 web
docker compose -f infra/docker-compose.yml --env-file .env --profile app up -d   # coordinator, workers, web
```

`install -d` creates missing parents as root, so name every level; `/srv` must exist; for another directory list all levels below the existing one.

## Health check, restart, logs

- Node: `fnn-cli -u http://$RPC_LISTENING_ADDR info | grep -q pubkey` in the container (`node_info` over JSON-RPC; `fnn-cli` ships in the archive). Logs `RUST_LOG=info`. Interval 30 s, `start_period` 60 s.
- Caddy: `wget` to the admin API `127.0.0.1:2019`.
- coordinator waits for healthy Artist and Hub, `worker-i` for its own node (`depends_on: service_healthy`).
- All services: `restart: unless-stopped`, logs `json-file` 10 MB x 3.
- Rate limit is in coordinator ([coordinator-upload.md](coordinator-upload.md)).

## coordinator, workers, channels

Profile `app`: `coordinator`, `worker-1..3`, `web`; profile `setup`: `channels` (writes `infra/net/network.json` to the host; only `infra/net` is mounted, read-only for coordinator; runs as `STAND_UID`). Sandbox: `read_only`, `cap_drop: ALL`, `no-new-privileges`; tmpfs `/tmp` for coordinator, workers and `channels`, web has none. Limits: worker 2 CPU (Blender `-t 2`), 2 GB; coordinator 2 CPU, 3 GB (reference renders in Blender, up to 256 MB of frames `OUTPUT_MAX_BYTES`, upload parsing ~200 MB, ffmpeg). Volumes `replays` and `uploads`. A worker is only in `rpc_wi`: to coordinator (10.77.x.3:8080) and its own node; `channels` is on all `rpc_*` (one-shot, no listener). `TRUST_PROXY=1`. Worker healthcheck is the coordinator `/api/health` response. For Artist and W1..W3 `FIBER_LISTENING_ADDR` is the address on their `p2p_*`, but that fnn reads it is not verified (configs listen on 0.0.0.0, channels do not prove it); Hub has four networks, so none is set. `REBALANCE_INTERVAL_MS` turns on the coordinator rebalance timer (empty: off), manually it is the command in `infra/README.md`.

Risk: reference renders of uploaded scenes run inside the coordinator container, which has internet and Artist node payment RPC access; `.blend` scripts are off via `--disable-autoexec`; a separate render container is for later.

## What was verified by running

First install 14.12 (images, read-only root, `funding-address.ts` addresses, channels, jobs of 8 and 24 frames): measurements and unverified items: `infra/README.md`.

## Channels

The script `node packages/fnn/scripts/setup-channels.ts`, running it, amounts, what it writes: [infra-channels.md](infra-channels.md).
