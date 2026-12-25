#!/bin/bash
set -euo pipefail
require_release_window() {
  case "$(TZ=Europe/Moscow date +%H)" in
    03|04) return 0 ;;
    *) echo 'Container update outside 03:00-05:00 Europe/Moscow' >&2; return 1 ;;
  esac
}
require_release_window
release=${1:?Missing archive SHA-256}
expected_source=${2:-}
revision=${3:-}
if [[ -n "$revision" ]]; then
  [[ "$revision" =~ ^[0-9a-f]{40}$ && -n "$expected_source" ]] || exit 2
fi
[[ "$release" =~ ^[0-9a-f]{64}$ ]] || exit 2
if [[ -n "$expected_source" ]]; then
  [[ "$expected_source" =~ ^[0-9a-f]{64}$ ]] || exit 2
  source_verifier="$(dirname "$0")/release-source-hash.js"
  if [[ -n "$revision" ]]; then source_verifier=deploy/release-source-hash.js; fi
fi
archive="/root/recipeboibot-test-release-$release.tgz"
printf '%s  %s\n' "$release" "$archive" | sha256sum -c -
cd /opt/recipeboibot-test
exec 9>/tmp/recipeboibot-test-deploy.lock
flock -n 9 || { echo 'Another test deployment is running' >&2; exit 1; }
exec 8>/tmp/recipeboibot-docker-deploy.lock
flock -n 8 || { echo 'Another Docker deployment is running' >&2; exit 1; }
if [ -f deploy/storage.py ]; then python3 deploy/storage.py preflight test; fi
if [[ -n "$revision" ]]; then
  # Invalidate the previous receipt before a retry, even for the same commit.
  rm -f -- backups/verified-release
  printf '%s  %s\n' "$release" "$archive" | sha256sum -c -
fi
test -f .env.local
test -f backups/backup.key
docker exec recipeboibot-test node --input-type=module -e "import {config} from './src/config.js'; if(!config.testContour || config.testBotUsername!=='recipeboi_test_bot') process.exit(1)"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup="backups/source-before-parity-$stamp.tgz"
previous="recipeboibot-test-app:before-parity-$stamp"
umask 077
backup_paths=(src public Dockerfile package.json compose.test.yaml)
[[ -d deploy ]] && backup_paths+=(deploy)
[[ -d scripts ]] && backup_paths+=(scripts)
[[ -d test ]] && backup_paths+=(test)
tar -czf "$backup" "${backup_paths[@]}"
running_image="$(docker inspect --format '{{.Image}}' recipeboibot-test)"
docker tag "$running_image" "$previous"
replace_source_directories() {
  # Fixed source paths only: never remove env, compose, backups or data volumes.
  rm -rf -- /opt/recipeboibot-test/src /opt/recipeboibot-test/public /opt/recipeboibot-test/deploy /opt/recipeboibot-test/scripts /opt/recipeboibot-test/test
}
rollback() {
  trap - ERR HUP INT TERM
  echo 'Test release failed; restoring source and image' >&2
  replace_source_directories
  tar -xzf "$backup"
  docker tag "$previous" recipeboibot-test-app:latest
  docker compose -f compose.test.yaml up -d --no-build app
  if [ -f deploy/video-worker.py ] && docker exec recipeboibot-test test -f /app/src/video-worker-server.js; then python3 deploy/video-worker.py recipeboibot-test
  elif [ "$(docker inspect --format '{{ index .Config.Labels "recipe.import-worker" }}' recipeboibot-test-media 2>/dev/null)" = recipeboibot-test ]; then docker rm -f recipeboibot-test-media; fi
  if [[ $(docker inspect --format '{{.State.Health.Status}}' recipeboibot-test) = healthy ]]; then
    bash deploy/retention.sh test --apply || echo 'Rollback restored runtime; retention needs retry' >&2
  else
    echo 'Retention deferred until restored runtime is healthy' >&2
  fi
  exit 1
}

trap rollback ERR HUP INT TERM
replace_source_directories
# Site build inputs belong to the isolated tests only. Keep them under the
# versioned deploy directory so the regular rollback replaces them too.
# Under umask 077 tar may create the intermediate directory as root-only.
# Mount each versioned public leaf separately without changing host permissions.
tar -xzf "$archive" --transform='s,^landing/,deploy/landing/,'
test -f deploy/landing/offers/preview.mjs
test -f deploy/landing/my-recipes/metrika-frame.js
docker compose -f compose.test.yaml build app
# Pin the exact image before testing. The mounted fixtures are read-only.
tested_image=$(docker image inspect --format '{{.Id}}' recipeboibot-test-app:latest)
[[ "$tested_image" =~ ^sha256:[0-9a-f]{64}$ ]]
isolated=(docker run --rm --network none -e BOT_PLATFORM=telegram -e TELEGRAM_POLLING=false
  -v "$PWD/test:/app/test:ro" -v "$PWD/deploy:/app/deploy:ro" -v "$PWD/scripts:/app/scripts:ro"
  -v "$PWD/deploy/landing/offers:/app/landing/offers:ro" -v "$PWD/deploy/landing/my-recipes:/app/landing/my-recipes:ro")
if [[ -n "$revision" ]]; then
  "${isolated[@]}" "$tested_image" node --input-type=module -e '
    import {readFileSync} from "node:fs";
    for (const file of ["landing/offers/preview.mjs","landing/my-recipes/metrika-frame.js",
      "deploy/readiness.test.js","deploy/family-extra.mjs","deploy/verified-image.sh",
      "scripts/fixtures/max-virtual-time.mjs","test/max-transport.test.js"]) {
      if (!readFileSync(file).length) throw Error("Empty release fixture: " + file);
    }'
  [[ $(docker run --rm -i --network none "$tested_image" node --input-type=module < "$source_verifier") = "$expected_source" ]]
fi
"${isolated[@]}" "$tested_image" node --test --test-concurrency=1 > "backups/tests-$stamp.log" 2>&1
tail -n 10 "backups/tests-$stamp.log"
[[ $(docker image inspect --format '{{.Id}}' recipeboibot-test-app:latest) = "$tested_image" ]]
# Only after building do we know the actual growth. Leave the reserve for
# both promotions and the test backup before the first planned stop.
if [[ -n "$revision" ]]; then
  available=$(df -B1 --output=avail /opt/recipeboibot-test | tail -1)
  release_bytes=$(stat -c %s "$archive")
  remaining=$((4 * release_bytes))
  if (( remaining < 640 * 1024 * 1024 )); then remaining=$((640 * 1024 * 1024)); fi
  (( available >= 6 * 1024 * 1024 * 1024 + remaining + 128 * 1024 * 1024 ))
fi
require_release_window
docker compose -f compose.test.yaml stop app
python3 deploy/storage.py create test

python3 deploy/enable-persistent-logs.py recipeboibot-test compose.test.yaml
docker compose -f compose.test.yaml up -d --no-build app
for attempt in $(seq 1 30); do
  health=$(docker inspect --format '{{.State.Health.Status}}' recipeboibot-test)
  if [ "$health" = healthy ]; then
    curl -fsS --max-time 15 https://recipeboibot-test.89-223-123-75.sslip.io/healthz
    curl -fsS --max-time 15 http://127.0.0.1:3088/readyz | grep -F '"ok":true' >/dev/null
    if [[ -n "$expected_source" ]]; then
      actual_source=$(docker exec -i recipeboibot-test node --input-type=module < "$source_verifier")
      [[ "$actual_source" == "$expected_source" ]]
    fi
    python3 deploy/video-worker.py recipeboibot-test
    if [[ -f /var/lib/dishfinder-family/test/guard.py ]]; then
      python3 /var/lib/dishfinder-family/test/guard.py --guard test
    fi
    if [[ -n "$revision" ]]; then
      bash deploy/verified-image.sh recipeboibot-test "$revision" "$release" "$expected_source" "$tested_image"
      printf '%s\n' "$revision" > DEPLOYED_REVISION
    fi
    printf '%s\n' "$release" > DEPLOYED_ARCHIVE_SHA256
    trap - ERR HUP INT TERM
    bash deploy/retention.sh test --apply || { echo 'Runtime published, but retention failed; see backups/retention-error' >&2; exit 1; }
    if [[ -n "$revision" ]]; then
      bash deploy/verified-image.sh record "$revision" "$release" "$expected_source" "$tested_image"
      echo "Verified release image: $tested_image"
    fi
    printf '\nTest release published: %s\n' "$release"
    exit 0
  fi
  sleep 2
done
false
