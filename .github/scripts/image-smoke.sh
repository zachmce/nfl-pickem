#!/usr/bin/env bash
# Starts a built image and checks that it works: image-smoke.sh backend|frontend <image>
# The unit tests run on the runner, never in the image, so this is the only check of the
# base image's interpreter and libraries. Needs PYTHON_VERSION (e.g. 3.15) for the backend.
set -euo pipefail
kind=${1:?usage: image-smoke.sh backend|frontend <image>}
image=${2:?usage: image-smoke.sh backend|frontend <image>}
net="smoke-$kind-$$"
app="$net-app"; db="$net-db"

cleanup() {
  local rc=$?
  [ "$rc" -eq 0 ] || { echo "--- $app log ---"; docker logs --tail 80 "$app" 2>&1 || true; }
  docker rm -f "$app" "$db" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT

# fetch <path>: the body, once the app answers; fails after 60 s or if the container exits.
fetch() {
  local port
  for _ in $(seq 60); do
    if [ "$(docker inspect -f '{{.State.Running}}' "$app")" != true ]; then
      echo "::error::$image exited at startup" >&2; return 1
    fi
    port=$(docker port "$app" | head -1 | sed 's/.*://')
    curl -fsS -m 5 "http://127.0.0.1:$port$1" 2>/dev/null && return 0
    sleep 1
  done
  echo "::error::$image did not answer on $1 within 60 s" >&2
  return 1
}

# healthy: the image's own HEALTHCHECK passes; fails after 60 s.
healthy() {
  local status
  for _ in $(seq 60); do
    status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$app")
    [ "$status" = healthy ] && return 0
    [ "$status" = none ] && break
    sleep 1
  done
  echo "::error::$image healthcheck is '$status', not healthy" >&2
  docker inspect -f '{{if .State.Health}}{{json .State.Health.Log}}{{end}}' "$app" >&2
  return 1
}

docker network create "$net" >/dev/null
case "$kind" in
  backend)
    want=${PYTHON_VERSION:?set PYTHON_VERSION}
    got=$(docker run --rm "$image" python -c 'import sys; print("%d.%d" % sys.version_info[:2])')
    if [ "$got" != "$want" ]; then
      echo "::error::The image runs Python $got, but CI tests on $want. Move both together."
      exit 1
    fi
    docker run -d --name "$db" --network "$net" -e POSTGRES_USER=smoke -e POSTGRES_PASSWORD=smoke \
      -e POSTGRES_DB=smoke postgres:17-alpine >/dev/null
    for _ in $(seq 60); do
      # -h: the init phase listens on the socket only, so TCP means the real server is up.
      docker exec "$db" pg_isready -q -h 127.0.0.1 -U smoke && break
      sleep 1
    done
    env=(-e POSTGRES_HOST="$db" -e POSTGRES_USER=smoke -e POSTGRES_PASSWORD=smoke -e POSTGRES_DB=smoke)
    docker run --rm --network "$net" "${env[@]}" "$image" python -m app.bootstrap
    # The worker and the bot share this image; both need secrets or a broker to run, so import only.
    docker run --rm --network "$net" "${env[@]}" "$image" python -c 'import app.celery_app, app.bot.client'
    docker run -d --name "$app" --network "$net" -p 127.0.0.1::8000 "${env[@]}" "$image" >/dev/null
    body=$(fetch /api/health)
    grep -q '"ok"' <<<"$body" || { echo "::error::unexpected /api/health answer: $body"; exit 1; }
    healthy
    ;;
  frontend)
    # nginx refuses to start if the proxy upstream does not resolve.
    docker run -d --name "$app" --network "$net" --add-host backend:127.0.0.1 -p 127.0.0.1::8080 "$image" >/dev/null
    body=$(fetch /)
    grep -q 'id="root"' <<<"$body" || { echo "::error::/ is not the app's index.html"; exit 1; }
    healthy
    ;;
  *) echo "unknown kind: $kind" >&2; exit 2 ;;
esac
echo "$image starts, answers and reports healthy."
