#!/bin/bash
set -euo pipefail
umask 077
scope=${1:?}; mode=${2:?}
case "$scope" in
 production) name=recipeboibot;; test) name=recipeboibot-test;; max) name=recipeboibot-max;; *) exit 2;;
esac
root="/opt/$name"
[[ "$mode" = --check || "$mode" = --apply ]] || exit 2
[[ -d "$root/deploy" && ! -L "$root" && ! -L "$root/deploy" && ! -L "$root/backups" ]]
test -f "$root/backups/backup.key"
[[ $(docker inspect --format '{{.State.Health.Status}}' "$name") = healthy ]]
python3 -c 'import sqlite3,gzip,hashlib; assert sqlite3.sqlite_version_info >= (3,22,0)'
openssl version >/dev/null
kind=${5:-storage}
case "$kind" in storage|monitor|retention|video) ;; *) exit 2;; esac
check_video() {
  # No image build. Only the media sidecar of this exact running image is replaced.
  python3 "$root/deploy/storage.py" space "$scope"
  [[ -f "$root/deploy/video-worker.py" && ! -L "$root/deploy/video-worker.py" ]]
  [[ $(docker inspect --format '{{ index .Config.Labels "recipe.import-worker" }}' "$name-media") = "$name" ]]
  [[ $(docker inspect --format '{{.Image}}' "$name-media") = "$(docker inspect --format '{{.Image}}' "$name")" ]]
  docker exec "$name" node --input-type=module -e '
    import {DatabaseSync} from "node:sqlite";
    const db = new DatabaseSync(process.env.DATABASE_PATH, {readOnly:true});
    if (db.prepare("SELECT 1 FROM import_queue WHERE running=1 LIMIT 1").get()) throw Error("Import active, retry later");
    db.close();'
}
if [[ "$mode" = --check ]]; then
 if [[ "$kind" = video ]]; then check_video; fi
 printf '%s target ready: %s\n' "$kind" "$name"
 df -h "$root"
 exit 0
fi
revision=${3:?}; hash=${4:?}
if [[ "$kind" = video ]]; then
  case "$(TZ=Europe/Moscow date +%H)" in
    03|04) ;;
    *) echo 'Container update outside 03:00-05:00 Europe/Moscow' >&2; exit 1 ;;
  esac
fi
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$hash" =~ ^[a-f0-9]{64}$ ]]
archive="/root/recipeboibot-storage-$hash.tgz"
printf '%s  %s\n' "$hash" "$archive" | sha256sum -c -
exec 8>/tmp/recipeboibot-docker-deploy.lock
flock -n 8 || { echo 'Another release or backup is running' >&2; exit 1; }
cd "$root"
before=$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$name")
stamp=$(date -u +%Y%m%dT%H%M%SZ)
if [[ "$kind" = video ]]; then
  file=deploy/video-worker.py
  tmp=$(mktemp deploy/.video-worker.XXXXXXXX)
  trap 'rm -f -- "$tmp"' EXIT
  tar -xOzf "$archive" "$file" > "$tmp"
  test -s "$tmp"
  python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read())' "$tmp"
  check_video
  cp -p -- "$file" "backups/video-worker-before-$stamp.py"
  chmod 644 "$tmp"
  # Keep the previous launcher in place until the new worker passes its health check.
  rollback_video() {
    trap - ERR HUP INT TERM
    python3 "$file" "$name"
    exit 1
  }
  trap rollback_video ERR HUP INT TERM
  python3 "$tmp" "$name"
  [[ $(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$name") = "$before" ]]
  [[ $(docker inspect --format '{{.State.Health.Status}}' "$name") = healthy ]]
  mv -f -- "$tmp" "$file"
  trap - ERR HUP INT TERM
  rm -- "$archive"
  printf 'Video worker installed: %s %s\n' "$name" "$revision"
  exit 0
fi
if [[ "$kind" = monitor || "$kind" = retention ]]; then
  file=deploy/ops-monitor.sh
  if [[ "$kind" = retention ]]; then file=deploy/retention.sh; fi
  [[ -f "$file" && ! -L "$file" ]]
  tmp=$(mktemp deploy/.infra.XXXXXXXX)
  trap 'rm -f -- "$tmp"' EXIT
  tar -xOzf "$archive" "$file" > "$tmp"
  test -s "$tmp"
  if [[ "$kind" = retention ]]; then
    bash -n "$tmp"
    bash "$tmp" "$scope" --check
  else
    sh -n "$tmp"
  fi
  expected=$(sha256sum "$tmp" | cut -d' ' -f1)
  cp -p -- "$file" "backups/$(basename "$file" .sh)-before-$stamp.sh"
  chmod 700 "$tmp"
  mv -f -- "$tmp" "$file"
  printf '%s  %s\n' "$expected" "$file" | sha256sum -c -
  rm -- "$archive"
  [[ $(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$name") = "$before" ]]
  printf '%s installed: %s %s\n' "$kind" "$name" "$revision"
  exit 0
fi
files=(deploy/storage.py deploy/backup.sh deploy/retention.sh deploy/ops-monitor.sh deploy/apply-release.sh deploy/apply-test-release.sh deploy/apply-max-release.sh)
existing=()
for file in "${files[@]}"; do [[ ! -f "$file" ]] || existing+=("$file"); done
tar -czf "backups/storage-tools-before-$stamp.tgz" "${existing[@]}"
printf 'Storage rollout incomplete\n' > backups/retention-error
# Only the fixed, committed infrastructure files enter the live tree.
python3 - "$archive" <<'PY'
import sys,tarfile
allowed={'deploy/storage.py','deploy/backup.sh','deploy/retention.sh','deploy/ops-monitor.sh','deploy/apply-release.sh','deploy/apply-test-release.sh','deploy/apply-max-release.sh'}
with tarfile.open(sys.argv[1]) as archive:
 files=[m for m in archive.getmembers() if not m.isdir()]
 assert {m.name for m in files}==allowed and all(m.isfile() for m in files)
 for member in files:
  data=archive.extractfile(member).read()
  import pathlib,os
  p=pathlib.Path(member.name);tmp=p.with_name(p.name+'.storage-new')
  assert not p.is_symlink() and not tmp.is_symlink()
  with open(tmp,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
  os.chmod(tmp,0o700);os.replace(tmp,p)
PY
python3 deploy/storage.py create "$scope"
python3 deploy/storage.py apply "$scope"
bash deploy/retention.sh "$scope" --apply
python3 deploy/storage.py check "$scope"
[[ $(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$name") = "$before" ]]
[[ $(docker inspect --format '{{.State.Health.Status}}' "$name") = healthy ]]
printf '%s\n' "$revision" > STORAGE_DEPLOYED_REVISION
rm -- "$archive"
df -h "$root"
printf 'Storage release verified without runtime restart: %s %s\n' "$name" "$revision"
