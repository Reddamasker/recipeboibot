#!/bin/bash
# New test-only units. Fail closed if an operator has changed a managed file.
set -euo pipefail
mode=${1:-}
[[ "$mode" == --check || "$mode" == --apply ]] || exit 2
cd -- "$(dirname -- "$0")"
sha256sum --check SHA256SUMS
app=/opt/recipeboibot-test-prices
unit=/etc/systemd/system/recipeboibot-test-prices
test -f /opt/recipeboibot-test/src/family-prices.js
test ! -L "$app"
test ! -e "$app" || test -d "$app"
for item in "$app/family-extra.mjs" "$unit.service" "$unit.timer"; do
  test ! -L "$item"
  if [[ -e "$item" ]]; then cmp "$item" "$(basename "$item")"; fi
done
systemd-analyze verify ./recipeboibot-test-prices.service ./recipeboibot-test-prices.timer
docker exec -i --user node recipeboibot-test node --input-type=module - --check < family-extra.mjs
if [[ "$mode" == --apply ]]; then
  install -d -o root -g root -m 755 "$app"
  install -o root -g root -m 644 family-extra.mjs "$app/family-extra.mjs"
  install -o root -g root -m 644 recipeboibot-test-prices.{service,timer} /etc/systemd/system/
  systemctl daemon-reload
  systemctl start recipeboibot-test-prices.service
  systemctl enable --now recipeboibot-test-prices.timer
  systemctl is-active --quiet recipeboibot-test-prices.timer
  systemctl list-timers --no-legend recipeboibot-test-prices.timer
fi
