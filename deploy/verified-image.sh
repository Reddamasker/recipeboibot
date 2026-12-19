#!/bin/bash
# Called under the Docker lock. Latest tags and source checksums alone are not proof.
set -euo pipefail
root=/opt/recipeboibot-test
receipt="$root/backups/verified-release"
verifier="$root/deploy/release-source-hash.js"

check_running() {
  local name=$1 actual
  for actual in "$name" "$name-media"; do
    [[ $(docker inspect --format '{{.Image}} {{.State.Health.Status}}' "$actual") == "$image_id healthy" ]] || {
      echo "Image or health mismatch: $actual" >&2; return 1;
    }
    [[ $(docker exec -i "$actual" node --input-type=module < "$verifier") == "$source_hash" ]] || {
      echo "Running source mismatch: $actual" >&2; return 1;
    }
  done
}

read_receipt() {
  local version rev checksum tree when extra now
  [[ -f "$receipt" && ! -L "$receipt" ]]
  read -r version rev checksum tree image_id when extra < "$receipt"
  [[ "$version" = v1 && "$rev" = "$revision" && "$checksum" = "$archive_hash" && "$tree" = "$source_hash" && -z "$extra" ]]
  [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ && "$when" =~ ^[1-9][0-9]{9}$ ]]
  now=$(date +%s)
  (( now >= when && now - when < 3600 ))
  [[ $(cat "$root/DEPLOYED_ARCHIVE_SHA256") = "$archive_hash" ]]
  [[ $(cat "$root/DEPLOYED_REVISION") = "$revision" ]]
  [[ $(docker image inspect --format '{{.Id}}' "$image_id") = "$image_id" ]]
  check_running recipeboibot-test
}

verify_runtime() {
  local name=$1
  check_running "$name"
  docker exec -i -e EXPECTED_NAME="$name" "$name" node --input-type=module <<'JS'
import { config, assertConfig } from './src/config.js';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
assertConfig();
const name = process.env.EXPECTED_NAME;
const isTest = name === 'recipeboibot-test', isMax = name === 'recipeboibot-max';
assert.equal(config.botPlatform, isMax ? 'max' : 'telegram');
assert.equal(config.testContour, isTest);
assert.equal(config.telegramPolling, !isMax);
assert.equal(config.robokassaTest, isTest);
if (isTest) assert.equal(config.testBotUsername, 'recipeboi_test_bot');
const db = new DatabaseSync(config.databasePath, {readOnly: true});
try {
  for (const table of ['users', 'payment_orders']) db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get();
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
} finally { db.close(); }
const response = await fetch('http://127.0.0.1:3087/readyz', {signal: AbortSignal.timeout(10000)});
assert.equal(response.ok, true);
const ready = await response.json();
assert.equal(ready.ok, true);
assert.equal(ready.billing?.configured, config.robokassaConfigured);
JS
}

main() {
  local action=$1 revision=$2 archive_hash=$3 source_hash=$4 image_id=${5:-}
  [[ "$revision" =~ ^[0-9a-f]{40}$ && "$archive_hash" =~ ^[0-9a-f]{64}$ && "$source_hash" =~ ^[0-9a-f]{64}$ ]]
  case "$action" in
    production|max)
      read_receipt
      if [[ "$action" = max ]]; then
        [[ $(cat /opt/recipeboibot/DEPLOYED_REVISION) = "$revision" ]]
        check_running recipeboibot
      fi
      printf '%s\n' "$image_id"
      ;;
    recipeboibot|recipeboibot-test|recipeboibot-max)
      [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]
      verify_runtime "$action"
      ;;
    record)
      [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]
      check_running recipeboibot-test
      umask 077
      printf 'v1 %s %s %s %s %s\n' "$revision" "$archive_hash" "$source_hash" "$image_id" "$(date +%s)" > "$receipt.tmp"
      mv -f "$receipt.tmp" "$receipt"
      ;;
    *) exit 2 ;;
  esac
}

if [[ "$0" = "$BASH_SOURCE" ]]; then main "$@"; fi
