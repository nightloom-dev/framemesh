#!/bin/sh
# Starts fnn the way its README does: `FIBER_SECRET_KEY_PASSWORD=... fnn -c config.yml -d <data dir>`.
# Refuses to start without a password or a key file; it never creates either (the operator puts them there).
set -eu
[ -n "${FIBER_SECRET_KEY_PASSWORD:-}" ] || { echo "FIBER_SECRET_KEY_PASSWORD is empty" >&2; exit 1; }
[ -f /fiber/ckb/key ] || { echo "/fiber/ckb/key is missing: the operator must put the node key there" >&2; exit 1; }
exec fnn -c "${FNN_CONFIG:?}" -d /fiber
