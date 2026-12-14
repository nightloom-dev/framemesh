# infra: compose-стенд

Стенд целиком на одном сервере под Docker Compose: `infra/docker-compose.yml`. Здесь пять нод fnn, Caddy, coordinator, `worker-1..3`, web (образы `apps/*/Dockerfile`, контекст — корень репо) и одноразовый `channels`. Порядок первого запуска и замеры первой установки (14.12) — `infra/README.md`.

## Что лежит в infra/

| Файл | Зачем |
| --- | --- |
| `docker-compose.yml` | сервисы, сети, тома, healthcheck, лимиты логов |
| `fnn/Dockerfile` | образ ноды из релизного архива `fnn_v0.10.1-x86_64-linux-portable.tar.gz` (nervosnetwork/fiber), sha256 закреплён, при расхождении сборка падает |
| `fnn/entrypoint.sh` | запуск `fnn -c <конфиг> -d /fiber`; без пароля или без `ckb/key` нода не стартует; сам ничего не создаёт |
| `fnn/config.hub.yml`, `fnn/config.leaf.yml` | `config/testnet/config.yml` тега v0.10.1 с правками, помеченными `framemesh:`. Hub оставил bootnode-ы Pudge. У Artist и W1..W3 bootnode-ов нет |
| `Caddyfile` | один сайт `FRAMEMESH_DOMAIN`, HTTPS, `/api/*` и `/ws/jobs/*` на coordinator:8080, остальное на web:80; `/ws/worker` наружу не отдаётся |
| `apps/coordinator/test/infra-compose.test.ts` | разбор `docker compose config` и проверка файлов; лежит в путях coordinator, чтобы его брал корневой vitest |

## Сети: кто кого видит

Все сети, кроме `ingress` и `egress`, `internal: true` (выхода наружу нет). Подсети: 10.77.0.0/16, по одной /29 на сеть, адреса заданы в compose.

| Сеть | Подсеть | Участники (адрес) |
| --- | --- | --- |
| `ingress` | авто | caddy (порты `CADDY_HTTP_PORT`=80, `CADDY_HTTPS_PORT`=443 и 443/udp; единственные порты хоста) |
| `edge` | авто | caddy, web, coordinator |
| `egress` | авто | 5 нод и coordinator: выход к CKB RPC и публичным нодам Pudge; `enable_icc: false`, участники друг друга не видят |
| `rpc_artist` | 10.77.1.0/29 | fnn-artist .2, coordinator .3 |
| `rpc_hub` | 10.77.2.0/29 | fnn-hub .2, coordinator .3 |
| `rpc_w1`, `rpc_w2`, `rpc_w3` | 10.77.3.0/29, .4.0/29, .5.0/29 | fnn-wi .2, coordinator .3, worker-i .4 (канал воркера к coordinator) |
| `p2p_artist_hub` | 10.77.10.0/29 | fnn-artist .2, fnn-hub .3 |
| `p2p_hub_w1`, `_w2`, `_w3` | 10.77.11.0/29, .12.0/29, .13.0/29 | fnn-hub .2, fnn-wi .3 |

Порты нод на хост не публикуются. Входящих соединений снаружи не нужно: Hub сам ходит к публичной ноде Pudge через `egress`.

### Адреса нод (порт RPC 8227, p2p 8228)

Везде, где ноду набирают, только статические адреса, не имена сервисов: имя может ответить адресом из `egress`, а там трафик между контейнерами отключён. Скрипт каналов набирает пиров по этим адресам.

| Нода | RPC | P2P |
| --- | --- | --- |
| fnn-artist | 10.77.1.2:8227 | 10.77.10.2:8228 (сеть с Hub) |
| fnn-hub | 10.77.2.2:8227 | 10.77.10.3:8228 (с Artist), 10.77.11.2, 10.77.12.2, 10.77.13.2 :8228 (с W1, W2, W3) |
| fnn-w1 | 10.77.3.2:8227 | 10.77.11.3:8228 |
| fnn-w2 | 10.77.4.2:8227 | 10.77.12.3:8228 |
| fnn-w3 | 10.77.5.2:8227 | 10.77.13.3:8228 |

Coordinator на `rpc_*` имеет адрес .3, `worker-i` на `rpc_wi` — .4. RPC слушает только на своём адресе (`RPC_LISTENING_ADDR`, переменная окружения, её читает fnn: `crates/fiber-lib/src/rpc/config.rs` тега v0.10.1). Конфиги держат `127.0.0.1:8227`: адрес `0.0.0.0` или публичный fnn без `rpc.biscuit_public_key` не принимает и не стартует. Токена нет; адрес 10.x для fnn не публичный. Переменные `FNN_*_RPC` у coordinator и воркеров заданы один раз в compose (блок `x-rpc-url`).

## Ключи и пароли: кладёт человек на сервере

Репозиторий ключей не создаёт и не хранит. По исходникам тега v0.10.1:

- Ключ кошелька: `<каталог данных>/ckb/key`. Это hex без `0x` (с `0x` fnn отказывает); при первом старте с паролем нода шифрует файл на месте. Файла нет — нода останавливается с ошибкой, сама его не создаёт.
- Пароль: переменная `FIBER_SECRET_KEY_PASSWORD`, без неё нода не стартует. Пароль после первого старта не менять и не терять.
- `fiber/sk` (идентичность ноды в сети, от неё `node_id`) нода при отсутствии создаёт сама. Хранить копию вместе с `ckb/key`, иначе после потери `node_id` сменится.
- Каталог данных: `$FNN_DATA_DIR/<artist|hub|w1|w2|w3>` (по умолчанию `/srv/framemesh/fnn`), монтируется в `/fiber`. Создаёт человек, compose сам его не создаст.
- Владелец каталога на всех уровнях: uid 10001 (пользователь `fnn` в образе), права `0700`, `ckb/key` `0600`. Нода пишет в каталог (`fiber/store`, `fiber/sk`), он не read-only.
- Пароли: `FNN_ARTIST_KEY_PASSWORD`, `FNN_HUB_KEY_PASSWORD`, `FNN_W1_KEY_PASSWORD`, `FNN_W2_KEY_PASSWORD`, `FNN_W3_KEY_PASSWORD` в `.env` у корня репозитория на сервере (`chmod 600`). `.env` в `.gitignore`, в git только `.env.example` без значений.
- `docker compose config` печатает значения переменных; вывод с настоящим `.env` никуда не вставлять.

## Запуск на сервере (команды для человека)

```
cp .env.example .env && chmod 600 .env        # заполнить домен, каталог данных, пять паролей
sudo install -d -m 0700 -o 10001 -g 10001 /srv/framemesh /srv/framemesh/fnn /srv/framemesh/fnn/{artist,hub,w1,w2,w3} /srv/framemesh/fnn/{artist,hub,w1,w2,w3}/ckb
# положить ckb/key каждой ноды (см. выше), chown 10001:10001, chmod 600
docker compose -f infra/docker-compose.yml --env-file .env config -q
docker compose -f infra/docker-compose.yml --env-file .env build fnn-artist   # один сервис на образ
docker compose -f infra/docker-compose.yml --env-file .env up -d   # ноды и Caddy
docker compose -f infra/docker-compose.yml --env-file .env --profile setup run --rm channels  # каналы, пишет infra/net/network.json (ноды пополнены; адреса — `packages/fnn/scripts/funding-address.ts`, см. README)
docker compose -f infra/docker-compose.yml --env-file .env --profile app build worker-1 web
docker compose -f infra/docker-compose.yml --env-file .env --profile app up -d   # coordinator, воркеры, web
```

`install -d` создаёт недостающие родители владельцем root, поэтому каждый уровень назван явно; `/srv` должен существовать; для другого каталога данных перечислить все уровни ниже существующего.

## Health check, перезапуск, логи

- Нода: `fnn-cli -u http://$RPC_LISTENING_ADDR info | grep -q pubkey` внутри контейнера (`node_info` по JSON-RPC; `fnn-cli` лежит в архиве). Логи нод `RUST_LOG=info`. Интервал 30 с, `start_period` 60 с.
- Caddy: `wget` на admin API `127.0.0.1:2019`.
- coordinator ждёт здоровых Artist и Hub, `worker-i` — свою ноду (`depends_on: service_healthy`).
- Все сервисы: `restart: unless-stopped`, логи `json-file` 10 МБ x 3.
- Rate limit — в coordinator (SPEC §6.4), не в Caddy.

## coordinator, воркеры, channels

Профиль `app`: `coordinator`, `worker-1..3`, `web`; профиль `setup`: `channels` (`docker compose --profile setup run --rm channels` пишет `infra/net/network.json` на хост, смонтирован только `infra/net` (его читает coordinator, read-only), запуск от `STAND_UID`). Песочница (SPEC §8.2): `read_only`, tmpfs `/tmp`, `cap_drop: ALL`, `no-new-privileges`. Лимиты (в SPEC чисел нет, выбраны здесь): воркер 2 CPU (Blender `-t 2`) и 2 ГБ; coordinator 2 CPU и 3 ГБ (эталоны в Blender, до 256 МБ кадров `OUTPUT_MAX_BYTES`, пик разбора загрузки ~200 МБ, ffmpeg). Тома `replays` и `uploads`. Воркер только в `rpc_wi`: к coordinator (10.77.x.3:8080) и своей ноде; `channels` сидит на всех `rpc_*` (одноразовый, без слушателя). `TRUST_PROXY=1`. Healthcheck воркера - ответ coordinator `/api/health`. Ноды Artist, W1..W3 слушают p2p только на адресе своей `p2p_*` (`FIBER_LISTENING_ADDR`); у Hub четыре сети, адрес не задан.

Риск: эталонные рендеры загруженных сцен идут внутри контейнера coordinator, у которого есть выход в интернет и доступ к платёжному RPC ноды Artist; скрипты в `.blend` выключены `--disable-autoexec`, отдельный контейнер-песочница для рендеров - задача на потом.

## Что проверено запуском

Первая установка на сервере 14.12 (образы, read-only корень, адреса `funding-address.ts`, каналы, джобы 8 и 24 кадра): замеры и непроверенное — `infra/README.md`.

## Каналы

Скрипт `node packages/fnn/scripts/setup-channels.ts`, запуск, суммы, что пишет: [infra-channels.md](infra-channels.md).
