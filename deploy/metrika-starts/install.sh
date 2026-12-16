#!/bin/bash
# Called over SSH with a committed archive on stdin. Does not recreate bot containers.
set -euo pipefail
umask 077
mode=$1
rev=$2
hash=$3
[[ "$mode" == --check || "$mode" == --apply ]]
[[ "$rev" =~ ^[0-9a-f]{40}$ && "$hash" =~ ^[0-9a-f]{64}$ ]]
exec 9>/run/recipeboibot-metrika.lock
flock -n 9
tmp=$(mktemp -d /run/dishfinder-metrika.XXXXXXXX)
conf=/etc/recipeboibot-metrika
program=/opt/recipeboibot-metrika
units=/etc/systemd/system
timer=recipeboibot-metrika.timer
check=recipeboibot-metrika@check.service
send=recipeboibot-metrika@send.service
rollback=0
paths=("$program/starts.py" "$program/revision" "$units/recipeboibot-metrika@.service" "$units/$timer" "$conf/read.token" "$conf/settings.json")
cleanup(){
  result=$?
  set +e
  if [[ "$rollback" == 1 ]]; then
    systemctl disable --now "$timer" >/dev/null 2>&1
    for i in "${!paths[@]}"; do
      if [[ -f "$backup/$i" ]]; then cp -a "$backup/$i" "${paths[$i]}"; else rm -f -- "${paths[$i]}"; fi
    done
    systemctl daemon-reload
    if [[ "$enabled" == 1 ]]; then systemctl enable "$timer"; fi
    if [[ "$active" == 1 ]]; then systemctl start "$timer"; fi
    echo "Installation rolled back" >&2
  fi
  rm -rf -- "$tmp"
  exit "$result"
}
trap cleanup EXIT
cat > "$tmp/code.tgz"
echo "$hash  $tmp/code.tgz" | sha256sum --check --status
tar -xzf "$tmp/code.tgz" -C "$tmp" --strip-components=2 deploy/metrika-starts
cd "$tmp"
python3 -B test_starts.py
python3 -B preflight.py "$tmp" "$mode"
systemd-analyze verify "$tmp/recipeboibot-metrika@.service" "$tmp/$timer"
if [[ "$mode" == --check ]]; then echo "Metrika preflight OK $rev"; exit 0; fi
active=0
enabled=0
if systemctl is-active --quiet "$timer"; then active=1; fi
if systemctl is-enabled --quiet "$timer" 2>/dev/null; then enabled=1; fi
if systemctl is-active --quiet "$send"; then echo 'Active delivery: retry after completion' >&2; exit 1; fi
backup="$conf/backup-$(date -u +%Y%m%dT%H%M%SZ)-${rev:0:8}"
mkdir -m 700 "$backup"
for i in "${!paths[@]}"; do
  if [[ -e "${paths[$i]}" ]]; then cp -a "${paths[$i]}" "$backup/$i"; fi
done
rollback=1
if [[ "$active" == 1 ]]; then systemctl stop "$timer"; fi
install -d -m 755 "$program"
install -m 644 starts.py "$program/starts.py"
printf '%s\n' "$rev" > "$program/revision"
install -m 600 read "$conf/read.token"
install -m 600 settings "$conf/settings.json"
install -m 644 "recipeboibot-metrika@.service" "$timer" "$units/"
systemctl daemon-reload
if ! systemctl start "$check"; then
  journalctl --no-pager -u "$check" -n 12
  exit 1
fi
cmp starts.py "$program/starts.py"
cmp "recipeboibot-metrika@.service" "$units/recipeboibot-metrika@.service"
cmp "$timer" "$units/$timer"
systemctl enable --now "$timer"
systemctl is-active --quiet "$timer"
rollback=0
echo "Installed $rev, backup $backup"
journalctl --no-pager -u "$check" -n 5
systemctl list-timers "$timer" --no-pager
