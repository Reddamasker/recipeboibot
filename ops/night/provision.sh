#!/bin/sh
# Runs only from the verified bootstrap tar. Never takes application code from a PR.
set -eu
umask 077
role=$1
state=/var/lib/recipeboibot-night/automatic
config=/etc/recipeboibot-night
app=/usr/local/lib/recipeboibot-night
units=/etc/systemd/system
test "$(id -u)" = 0
test ! -L "$app"
test ! -L "$config"
test ! -L "$state"
case "$role" in release|watch) ;; *) exit 2 ;; esac
if [ "$role" = release ] && systemctl is-active --quiet recipeboibot-auto-prepare.timer; then exit 2; fi
install -d -m700 "$config" "$state"
install -d -m755 "$app"
test "$(stat -c '%u' "$app")" = 0
if [ -e "$config/role" ]; then test "$(cat "$config/role")" = "$role"; fi
printf '%s\n' "$role" > "$config/role"
base64 -d peer.b64 > peer
printf '\n' >> peer
ssh-keygen -l -f peer >/dev/null
python3 -B test_night.py >&2
python3 -B test_automatic.py >&2
for file in install.py night.py automatic.py approval.py recovery.py inputs.sha256; do
    install -m644 "$file" "$app/$file.new"
    mv -T "$app/$file.new" "$app/$file"
done
if [ "$role" = watch ]; then
    # No shell operation via this identity. Only the installed ticket validator may use sudo.
    account=recipe-night
    home=/var/lib/recipe-night-link
    if ! id "$account" >/dev/null 2>&1; then
        useradd --system --no-create-home --home-dir "$home" --shell /bin/sh "$account"
    fi
    test "$(getent passwd "$account" | cut -d: -f6)" = "$home"
    test ! -L "$home"
    test ! -L "$home/.ssh"
    install -d -o root -g root -m755 "$home" "$home/.ssh"
    command="/usr/bin/python3 -I -B $app/automatic.py receive"
    printf 'restrict,command="sudo -n %s" %s\n' "$command" "$(cat peer)" > link.pub
    authorized="$home/.ssh/authorized_keys"
    if [ -e "$authorized" ]; then cmp -s link.pub "$authorized"; fi
    install -m644 link.pub "$authorized"
    printf '%s ALL=(root) NOPASSWD: %s\n' "$account" "$command" > sudo-rule
    visudo -cqf sudo-rule
    if [ -e /etc/sudoers.d/recipe-night ]; then cmp -s sudo-rule /etc/sudoers.d/recipe-night; fi
    install -m440 sudo-rule /etc/sudoers.d/recipe-night
    echo observer-installed
    exit 0
fi
# Recover only the verified recipient fingerprint from a completed, successful run.
# No plans or timers are copied, reopened or rearmed.
python3 -I -B - <<'PY'
from pathlib import Path
import json,re,os
root=Path('/var/lib/recipeboibot-night')
dest=Path('/etc/recipeboibot-night/recipient.receipt')
if not dest.exists():
    for path in sorted(root.glob('20*/release/result'),reverse=True):
        if path.is_symlink() or path.read_text().strip()!='complete':continue
        plan=path.with_name('plan.json')
        if not plan.is_file() or plan.is_symlink() or plan.stat().st_uid or plan.stat().st_mode & 0o077:continue
        receipt=json.loads(plan.read_bytes()).get('receipt','')
        if not re.fullmatch('[a-f0-9]{64}',receipt):continue
        dest.write_text(receipt+'\n')
        break
if not dest.is_file() or dest.is_symlink():raise SystemExit('missing attested recipient')
PY
install -m644 build.mjs "$app/build.mjs"
install -m644 verify.Dockerfile "$app/verify.Dockerfile"
if [ ! -f "$config/observer" ]; then
    ssh-keygen -q -t ed25519 -N '' -C 'night-observer-only' -f "$config/observer"
fi
printf '72.56.97.79 %s\n' "$(cat peer)" > known_hosts
if [ -e "$config/known_hosts" ]; then cmp -s known_hosts "$config/known_hosts"; fi
install -m600 known_hosts "$config/known_hosts"
# The only online build uses this installed Dockerfile and an empty build context.
docker build --iidfile "$config/image.new" -t recipeboibot-night-tests:1 - < verify.Dockerfile >&2
mv -T "$config/image.new" "$config/image"
for action in prepare control8; do
    arg=$action
    if [ "$action" = prepare ]; then arg=poll; fi
    cat > "auto-$action.service" <<EOF
[Unit]
Description=DishFinder night preparation $action
After=network-online.target docker.service
Wants=network-online.target
[Service]
Type=oneshot
UMask=0077
WorkingDirectory=$app
ExecStart=/usr/bin/python3 -I -B $app/automatic.py $arg
TimeoutStartSec=105min
Restart=no
EOF
    install -m644 "auto-$action.service" "$units/recipeboibot-auto-$action.service"
done
cat > prepare.timer <<'EOF'
[Unit]
Description=Look for a new owner-approved DishFinder release
[Timer]
OnCalendar=*-*-* *:00/5:00 Europe/Moscow
AccuracySec=5s
Persistent=no
Unit=recipeboibot-auto-prepare.service
[Install]
WantedBy=timers.target
EOF
install -m644 prepare.timer "$units/recipeboibot-auto-prepare.timer"
systemd-analyze verify "$units/recipeboibot-auto-control8.service" "$units/recipeboibot-auto-prepare.service" \
    "$units/recipeboibot-auto-prepare.timer" >&2
systemctl daemon-reload
cut -d' ' -f1,2 "$config/observer.pub"
