#!/bin/sh
set -eu
require_release_window() {
  case "$(TZ=Europe/Moscow date +%H)" in
    03|04) return 0 ;;
    *) echo 'Container update outside 03:00-05:00 Europe/Moscow' >&2; return 1 ;;
  esac
}
require_release_window
revision=${1:?Missing Git revision}
archive=${2:?Missing release archive}
health_url=${3:?Missing health URL}
expected_source=${4:-}
shared_hash=${5:-}
verified_image=
proof=/opt/recipeboibot-test/deploy/verified-image.sh
case "$revision" in *[!0-9a-f]*|'') echo 'Invalid revision' >&2; exit 2;; esac
test "${#revision}" -eq 40
if [ -n "$expected_source" ]; then
  case "$expected_source" in *[!0-9a-f]*) exit 2;; esac
  test "${#expected_source}" -eq 64
  source_verifier="$(dirname "$0")/release-source-hash.js"
fi
if [ -n "$shared_hash" ]; then
  case "$shared_hash" in *[!0-9a-f]*) exit 2;; esac
  test "${#shared_hash}" -eq 64
  test -n "$expected_source"
  test "$archive" = "/root/recipeboibot-test-release-$shared_hash.tgz"
  source_verifier=/opt/recipeboibot-test/deploy/release-source-hash.js
else
  test "$archive" = "/root/recipeboibot-release-$revision.tgz"
fi
case "$health_url" in https://*) ;; *) echo 'Invalid health URL' >&2; exit 2;; esac
test -f "$archive"
cd /opt/recipeboibot
exec 9>/tmp/recipeboibot-deploy.lock
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
exec 8>/tmp/recipeboibot-docker-deploy.lock
flock -n 8 || { echo 'Another Docker deployment is running' >&2; exit 1; }
if [ -f deploy/storage.py ]; then python3 deploy/storage.py preflight production; fi
if [ -n "$shared_hash" ]; then
  printf '%s  %s\n' "$shared_hash" "$archive" | sha256sum -c -
  verified_image=$(bash "$proof" production "$revision" "$shared_hash" "$expected_source")
  test -n "$verified_image"
fi
test -f .env.local
sudo -n sh deploy/backup.sh /opt/recipeboibot/backups --during-deploy
stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup="backups/source-before-git-$stamp.tgz"
previous="recipeboibot-recipeboibot:before-git-$stamp"
sudo -n tar -czf "$backup" src public deploy Dockerfile package.json compose.yaml
running_image="$(sudo -n docker inspect --format '{{.Image}}' recipeboibot)"
sudo -n docker tag "$running_image" "$previous"
rollback() {
  trap - HUP INT TERM
  echo 'Deployment failed; restoring previous source and image' >&2
  if [ -n "${expected_source:-}" ]; then sudo -n rm -rf -- /opt/recipeboibot/src /opt/recipeboibot/public; fi
  sudo -n tar -xzf "$backup" -C /opt/recipeboibot
  sudo -n docker tag "$previous" recipeboibot-recipeboibot:latest
  sudo -n docker compose up -d --no-deps --no-build recipeboibot
  if [ -f deploy/video-worker.py ] && docker exec recipeboibot test -f /app/src/video-worker-server.js; then python3 deploy/video-worker.py recipeboibot
  elif [ "$(docker inspect --format '{{ index .Config.Labels "recipe.import-worker" }}' recipeboibot-media 2>/dev/null)" = recipeboibot ]; then docker rm -f recipeboibot-media; fi
  restored=false
  restore_attempt=0
  while [ "$restore_attempt" -lt 30 ]; do
    if [ "$(sudo -n docker inspect --format '{{.State.Health.Status}}' recipeboibot)" = healthy ]; then
      restored=true
      break
    fi
    restore_attempt=$((restore_attempt + 1))
    sleep 2
  done
  if [ "$restored" = true ]; then
    sudo -n bash deploy/retention.sh production --apply || echo 'Rollback restored runtime; retention needs retry' >&2
  else
    echo 'Retention deferred until restored runtime is healthy' >&2
  fi
  exit 1
}
trap rollback HUP INT TERM

# Only the logging block of Compose is migrated; env, network and volumes stay intact.
if [ -n "$expected_source" ]; then sudo -n rm -rf -- /opt/recipeboibot/src /opt/recipeboibot/public || rollback; fi
if [ -n "$verified_image" ]; then
  # Never install the test harness or another contour's Compose file here.
  sudo -n tar -xzf "$archive" -C /opt/recipeboibot src public Dockerfile package.json \
    deploy/video-worker.py deploy/enable-persistent-logs.py deploy/ops-monitor.sh deploy/enable-monitor.sh \
    deploy/storage.py deploy/apply-storage.sh deploy/retention.sh deploy/backup.sh \
    deploy/recipeboibot-retention.service deploy/recipeboibot-retention.timer \
    deploy/recipeboibot-monitor.service deploy/recipeboibot-monitor.timer || rollback
  sudo -n docker tag "$verified_image" recipeboibot-recipeboibot:latest || rollback
  echo "Promoting verified image: $verified_image"
else
  sudo -n tar -xzf "$archive" -C /opt/recipeboibot || rollback
  sudo -n docker compose build recipeboibot || rollback
fi
require_release_window || rollback
sudo -n docker compose stop recipeboibot || rollback
sudo -n python3 deploy/enable-persistent-logs.py recipeboibot compose.yaml || rollback
sudo -n docker compose up -d --no-deps --no-build recipeboibot || rollback
i=0
while [ "$i" -lt 30 ]; do
  status=$(sudo -n docker inspect --format '{{.State.Health.Status}}' recipeboibot)
  if [ "$status" = healthy ]; then
    # Docker health only proves that HTTP is up; Telegram polling can still be starting.
    readiness_ok=false
    if readiness=$(curl --fail-with-body -sS --max-time 10 "$health_url/readyz"); then readiness_ok=true; fi
    if [ "$readiness_ok" != true ] || ! curl -fsS --max-time 10 "$health_url/healthz" || ! printf '%s\n' "$readiness" | grep -F '"ok":true' >/dev/null; then
      printf '\nWaiting for application readiness: %s\n' "$readiness" >&2
      i=$((i + 1))
      sleep 2
      continue
    fi
    if [ -n "$expected_source" ]; then
      actual_source=$(sudo -n docker exec -i recipeboibot node --input-type=module < "$source_verifier") || rollback
      [ "$actual_source" = "$expected_source" ] || rollback
    fi
    sudo -n python3 deploy/video-worker.py recipeboibot || rollback
    if [ -n "${verified_image:-}" ]; then
      bash "$proof" recipeboibot "$revision" "$shared_hash" "$expected_source" "$verified_image" || rollback
    fi
    sudo -n sh deploy/enable-monitor.sh || rollback
    if sudo -n test -f /var/lib/dishfinder-family/live/guard.py; then
      sudo -n python3 /var/lib/dishfinder-family/live/guard.py --guard live || rollback
    fi
    printf '%s\n' "$revision" | sudo -n tee /opt/recipeboibot/DEPLOYED_REVISION >/dev/null
    trap - HUP INT TERM
    sudo -n bash deploy/retention.sh production --apply || { echo 'Runtime published, but retention failed; see backups/retention-error' >&2; exit 1; }
    printf '\nPublished %s\n' "$revision"
    exit 0
  fi
  i=$((i + 1))
  sleep 2
done
rollback
