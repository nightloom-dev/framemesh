# infra: compose-стенд

Стенд целиком на одном сервере под Docker Compose: `infra/docker-compose.yml`. Здесь есть пять нод fnn, Caddy и заглушки. Заглушки: coordinator, `worker-1..3`, web. Их заменят следующие задачи.

## Что лежит в infra/

| Файл | Зачем |
| --- | --- |
| `docker-compose.yml` | сервисы, сети, тома, healthcheck, лимиты логов |
| `fnn/Dockerfile` | образ ноды из релизного архива `fnn_v0.10.1-x86_64-linux-portable.tar.gz` (nervosnetwork/fiber), sha256 закреплён, при расхождении сборка падает |
| `fnn/entrypoint.sh` | запуск `fnn -c <конфиг> -d /fiber`; без пароля или без `ckb/key` нода не стартует; сам ничего не создаёт |
| `fnn/config.hub.yml`, `fnn/config.leaf.yml` | `config/testnet/config.yml` тега v0.10.1 с правками, помеченными `framemesh:`. Hub оставил bootnode-ы Pudge. У Artist и W1..W3 bootnode-ов нет |
| `Caddyfile` | один сайт `FRAMEMESH_DOMAIN`, HTTPS, `/api/*` и `/ws/jobs/*` на coordinator:8080, остальное на web:80; `/ws/worker` наружу не отдаётся |
| `test/compose.test.ts` | разбор вывода `docker compose config` и проверка файлов; корневой vitest его пока не берёт (в `vitest.config.ts` нет `infra/`) |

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

Coordinator на `rpc_*` имеет адрес .3, `worker-i` на `rpc_wi` — .4. RPC слушает только на своём адресе (`RPC_LISTENING_ADDR`, переменная окружения, её читает fnn: `crates/fiber-lib/src/rpc/config.rs` тега v0.10.1). Конфиги держат `127.0.0.1:8227`: адрес `0.0.0.0` или публичный fnn без `rpc.biscuit_public_key` не принимает и не стартует. Токена в этом этапе нет; приватный адрес 10.x для fnn не публичный. Переменные `FNN_*_RPC` у coordinator и воркеров заданы один раз в compose (блок `x-rpc-url`).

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
docker compose -f infra/docker-compose.yml --env-file .env up -d --build          # ноды и Caddy
docker compose -f infra/docker-compose.yml --env-file .env --profile app up -d    # плюс заглушки (после задач coordinator, worker, web)
```

`install -d` создаёт недостающие родительские каталоги владельцем root, поэтому каждый уровень (`/srv/framemesh`, `fnn`, каталог ноды, `ckb`) назван явно. `/srv` должен уже существовать; если каталог данных другой, перечислить все его уровни ниже существующего.

## Health check, перезапуск, логи

- Нода: `fnn-cli -u http://$RPC_LISTENING_ADDR info | grep -q pubkey` внутри контейнера (`node_info` по JSON-RPC; `fnn-cli` лежит в архиве). Логи нод `RUST_LOG=info`. Интервал 30 с, `start_period` 60 с.
- Caddy: `wget` на admin API `127.0.0.1:2019`.
- coordinator ждёт здоровых Artist и Hub, `worker-i` — свою ноду (`depends_on: service_healthy`).
- Все сервисы: `restart: unless-stopped`, логи `json-file` 10 МБ x 3.
- Лимитов памяти и CPU для нод нет: в SPEC для них чисел нет (§8.2 даёт их только песочнице воркера, без цифр).
- Rate limit в Caddy не делается: SPEC §6.4 относит его к coordinator.

## Что осталось заглушкой

Профиль `app` (образ `alpine:3.21`, `sleep infinity`, healthcheck `true`): `coordinator` (задача coordinator: образ, healthcheck `/api/health`, переменные, порт 8080), `worker-1..3` (образ Blender, песочница по §8.2: read-only корень, tmpfs `/tmp`, лимиты), `web` (образ, порт 80). Размещение сетей у них уже настоящее. `infra/network.json` и `scripts/setup-channels.ts` — отдельные задачи.

## Не проверено без запуска

Сборка образа, имена файлов в архиве (`fnn`, `fnn-cli`, `config/` по `package-release.sh` тега), код выхода `fnn-cli` при недоступной ноде, формат вывода `pubkey`, запуск от uid 10001 с бинарём `portable`, теги `debian:bookworm-slim`, `caddy:2-alpine`, `alpine:3.21` (без закрепления по digest).
