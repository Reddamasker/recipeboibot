#!/bin/sh
set -eu

base_dir="${RECIPEBOIBOT_BASE_DIR:-/opt/recipeboibot}"
env_file="$base_dir/.env.local"
state_dir="${RECIPEBOIBOT_MONITOR_STATE_DIR:-/var/lib/recipeboibot-monitor}"
state_file="$state_dir/current-status"
container="${RECIPEBOIBOT_CONTAINER:-recipeboibot}"
local_url="${RECIPEBOIBOT_LOCAL_URL:-http://127.0.0.1:3087}"
public_url="${RECIPEBOIBOT_PUBLIC_URL:-https://dishfinder.ru}"
mode="${1:-}"

read_env() {
  key="$1"
  [ -f "$env_file" ] || return 0
  sed -n "s/^${key}=//p" "$env_file" | tail -n 1 | tr -d '\r' | sed 's/^"//;s/"$//'
}

alert_chat_id="$(read_env OPS_ALERT_CHAT_ID)"
telegram_token="$(read_env TELEGRAM_BOT_TOKEN)"
telegram_origin="https://api.telegram.org"

send_alert() {
  text="$1"
  if [ -z "$alert_chat_id" ] || [ -z "$telegram_token" ]; then
    printf '%s\n' "Monitoring alert was not delivered: OPS_ALERT_CHAT_ID or TELEGRAM_BOT_TOKEN is missing" >&2
    return 1
  fi
  alert_response="$(curl -fsS --max-time 20 -X POST "${telegram_origin}/bot${telegram_token}/sendMessage" \
    --data-urlencode "chat_id=${alert_chat_id}" \
    --data-urlencode "text=${text}")" || return 1
  if ! printf '%s' "$alert_response" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true[[:space:]]*[,}]'; then
    printf '%s\n' 'Monitoring alert was not confirmed by Telegram' >&2
    return 1
  fi
  printf '%s\n' 'Monitoring alert delivery confirmed by Telegram'
}

failures=""
add_failure() {
  if [ -n "$failures" ]; then failures="$failures
$1"; else failures="$1"; fi
}

if ! curl -fsS --max-time 10 "$local_url/healthz" >/dev/null; then add_failure "Локальный healthcheck недоступен"; fi
if ! curl -fsS --max-time 15 "$public_url/healthz" >/dev/null; then add_failure "Публичный healthcheck недоступен"; fi

container_state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}} {{.State.OOMKilled}} {{.State.StartedAt}}' "$container" 2>/dev/null || true)"
set -- $container_state
starting_grace=false
if [ "$#" -ne 5 ]; then
  add_failure "Контейнер не найден"
else
  if [ "$1" = "running" ] && [ "$2" = "starting" ] && [ "$3" = "0" ] && [ "$4" = "false" ]; then
    started_at="$(date -d "$5" +%s 2>/dev/null || true)"
    if [ -n "$started_at" ]; then
      startup_age=$(($(date +%s) - started_at))
      if [ "$startup_age" -ge 0 ] && [ "$startup_age" -lt 90 ]; then starting_grace=true; fi
    fi
  fi
  [ "$1" = "running" ] || add_failure "Контейнер не запущен: $1"
  if [ "$2" != "healthy" ] && [ "$starting_grace" != "true" ]; then add_failure "Контейнер unhealthy: $2"; fi
  [ "$3" = "0" ] || add_failure "Контейнер перезапускался: $3"
  [ "$4" = "false" ] || add_failure "Контейнер завершался по OOM"
fi

# Sample once. The existing percentage wording is the public interface.
disk_sample="$(df -Pk "$base_dir" | awk 'NR==2 && $4 ~ /^[0-9]+$/ && $5 ~ /^[0-9]+%$/ { sub(/%$/,"",$5); print $4, $5 }')"
if [ -z "$disk_sample" ]; then add_failure "Не удалось прочитать заполнение диска"; fi

# The same policy audits every contour, including MAX. A deployment holds this
# lock until its cleanup finishes, so an in-progress release is not a false alarm.
retention_status=0
if [ ! -f "$base_dir/deploy/retention.sh" ]; then
  add_failure "Отсутствует общий механизм ротации резервов и Docker"
else
  flock -n -E 75 /tmp/recipeboibot-docker-deploy.lock bash "$base_dir/deploy/retention.sh" --check-all >/dev/null 2>&1 || retention_status=$?
  case "$retention_status" in
    0) ;;
    75)
      # Skipping a busy deployment does not prove a previous failure recovered.
      if [ -f "$state_file" ] && grep -Fxq 'Нарушена ротация резервов или Docker в Telegram/MAX' "$state_file"; then
        add_failure "Нарушена ротация резервов или Docker в Telegram/MAX"
      fi
      ;;
    *) add_failure "Нарушена ротация резервов или Docker в Telegram/MAX";;
  esac
fi

latest_backup="$(find "$base_dir/backups" -maxdepth 1 -type f \( -name 'recipes-*.sqlite.enc' -o -name 'recipes-*.sqlite.gz.enc' \) -printf '%T@\n' 2>/dev/null | sort -nr | head -n 1 | cut -d. -f1)"
now="$(date +%s)"
if [ -z "$latest_backup" ]; then add_failure "Нет зашифрованной резервной копии БД"
elif [ $((now - latest_backup)) -gt 108000 ]; then add_failure "Локальная резервная копия старше 30 часов"
fi

offsite_marker="$base_dir/backups/offsite-last-success"
if [ ! -f "$offsite_marker" ]; then add_failure "Ещё не подтверждена внешняя резервная копия"
else
  offsite_age=$((now - $(stat -c %Y "$offsite_marker")))
  [ "$offsite_age" -le 129600 ] || add_failure "Внешняя резервная копия старше 36 часов"
fi

# BILLING_REQUIRED only enforces configuration at startup; it does not enable sales.
# Parse the live JSON with the existing container's Node runtime, without loading the app.
if readiness="$(curl -fsS --max-time 10 "$local_url/readyz")"; then
  if printf '%s' "$readiness" | docker exec -i "$container" node -e '
    const fs = require("node:fs");
    try {
      const status = JSON.parse(fs.readFileSync(0, "utf8"));
      if (status.iphoneLaunchesStalled === true) process.exit(3);
      process.exit(status.ok === true && status.service === "recipeboibot" && status.billing?.configured === true ? 0 : 1);
    } catch { process.exit(1); }
  '; then :
  else
    case "$?" in
      3) add_failure "Mini App на iPhone: загрузка без подтверждения первого экрана" ;;
      *) add_failure "Готовность платёжного контура не подтверждена" ;;
    esac
  fi
else
  add_failure "Проверка готовности платёжного контура недоступна"
fi

# Probe the same validation and merge used by the dashboard. HTTP 200 and healthy
# containers do not guarantee a compatible MAX aggregate. Bound the entire probe.
if ! timeout 20 docker exec "$container" node --input-type=module -e '
  try {
    const {config} = await import("./src/config.js");
    if (config.botPlatform === "telegram" && !config.testContour && config.yandexDirectMaxCampaignId) {
      const {readMaxFunnelSnapshot} = await import("./src/max-funnel.js");
      await readMaxFunnelSnapshot();
    }
  } catch { process.exit(1); }
'; then
  add_failure "Данные MAX недоступны в дашборде: ошибка обмена или несовместимая версия"
fi

# The application workers must not be responsible for detecting their own
# outages. Bound each read independently and preserve missing results as null.
purchase_sample=unknown
if [ -f "$base_dir/src/service-watch.js" ]; then
  # On first install Telegram is switched before MAX. Give only the missing
  # monitoring inputs the original 5 minute startup grace, once per host.
  mkdir -p "$state_dir"
  first_watch="$state_dir/support-watch-installed-at"
  if [ ! -f "$first_watch" ]; then printf '%s\n' "$now" > "$first_watch"; fi
  watch_age=$((now - $(cat "$first_watch")))
  read_summary() {
    target_container=$1
    shift
    sample="$(timeout 8 docker exec "$target_container" node --no-warnings "$@" 2>/dev/null)" || sample=null
    printf '%s\n' "${sample:-null}"
  }
  if services="$(
    {
      read_summary "$container" src/support-summary.js
      read_summary recipeboibot-max src/support-summary.js
      read_summary "$container" src/family-fulfillment-summary.js --private-alerts
      max_ready="$(curl -fsS --max-time 8 http://127.0.0.1:3089/readyz)" || max_ready=null
      printf '%s\n' "${max_ready:-null}"
    } | timeout 40 docker exec -i "$container" node src/service-watch.js
  )"; then
    if ! printf '%s\n' "$services" | grep -Fq 'Не подтверждена регулярная сверка оплат'; then purchase_sample=ready; fi
    if [ "$watch_age" -ge 0 ] && [ "$watch_age" -lt 300 ]; then
      services="$(printf '%s\n' "$services" | sed -e '/^Контроль обслуживания — .*нет свежей проверки очереди обращений$/d' \
        -e '/^Контроль обслуживания — Нет свежей проверки входов/d' \
        -e '/^Контроль обслуживания — Не подтверждена регулярная сверка оплат$/d')"
    fi
    [ -z "$services" ] || add_failure "$services"
  else
    add_failure 'Контроль обслуживания — недоступна проверка очередей'
  fi
fi

mkdir -p "$state_dir"
previous=""
[ ! -f "$state_file" ] || previous="$(cat "$state_file")"

# One incident survives small fluctuations, missing samples and changes of
# percentage. Only promote severity after confirmed delivery. Re-arm silently
# after 10 continuous minutes at least 512 MiB above the next release budget.
disk_state="$state_dir/disk-level"
disk_peak=0; disk_since=0; disk_last=0
if [ -f "$disk_state" ] && grep -Eq '^[0-3] [0-9]{1,11} [0-9]{1,11}$' "$disk_state"; then
  read -r disk_peak disk_since disk_last < "$disk_state" || disk_peak=0
elif printf '%s\n' "$previous" | grep -q '^Критически заполнен диск:'; then disk_peak=3
elif printf '%s\n' "$previous" | grep -q '^Диск заполнен на '; then disk_peak=1
fi
disk_level=0; disk_issue=""
if [ -n "$disk_sample" ]; then
  disk_free=$((${disk_sample% *} * 1024)); disk_used=${disk_sample#* }
  # Same floors as ops/night/night.py, including staging and the upload copy.
  archive_bytes=162922265
  for package in "${RECIPEBOIBOT_NIGHT_DIR:-/var/lib/recipeboibot-night}"/20??-??-??/release/release.tgz; do
    [ -f "$package" ] && [ ! -L "$package" ] || continue
    measured=$(stat -c %s "$package") || continue
    if [ "$measured" -gt 0 ]; then archive_bytes=$measured; fi
  done
  unit=$((archive_bytes * 2)); build=$((archive_bytes * 6))
  if [ "$unit" -lt 335544320 ]; then unit=335544320; fi
  if [ "$build" -lt 1073741824 ]; then build=1073741824; fi
  disk_need=$((6442450944 + build + 2 * unit + 2 * archive_bytes))
  if [ "$disk_used" -ge 90 ] || [ "$disk_free" -lt 4294967296 ]; then disk_level=3
  elif [ "$disk_free" -lt 6442450944 ]; then disk_level=2
  elif [ "$disk_free" -lt "$disk_need" ]; then disk_level=1
  fi
  if [ "$disk_level" -eq 3 ]; then disk_issue="Критически заполнен диск: ${disk_used}%"
  elif [ "$disk_level" -gt 0 ]; then disk_issue="Диск заполнен на ${disk_used}%"; fi
  if [ "$disk_level" -eq 0 ] && [ "$disk_free" -ge $((disk_need + 536870912)) ]; then
    if [ "$disk_since" -eq 0 ] || [ "$now" -lt "$disk_last" ] || [ $((now-disk_last)) -gt 300 ]; then disk_since=$now; fi
    if [ $((now-disk_since)) -ge 600 ]; then disk_peak=0; fi
  else disk_since=0; fi
  printf 'Disk free=%s required=%s deficit=%s level=%s\n' "$disk_free" "$disk_need" "$((disk_free < disk_need ? disk_need - disk_free : 0))" "$disk_level"
else disk_since=0; fi
if [ "$disk_level" -gt "$disk_peak" ]; then
  add_failure "$disk_issue"
  previous="$(printf '%s\n' "$previous" | sed '/^Диск заполнен на /d;/^Критически заполнен диск:/d')"
fi

if [ "$mode" = "--test-alert" ]; then
  send_alert "Твои рецепты: тест оповещений мониторинга успешно доставлен."
fi

# current-status contains only delivered incidents. Keep it compatible with
# releases that already notified the owner, including the offsite warning.
history="$state_dir/observations"
touch "$history"
: > "$history.next"
: > "$state_file.next"
new_issues=""
if [ "$disk_level" -gt 0 ] && [ "$disk_level" -le "$disk_peak" ]; then
  printf '%s\n' "$disk_issue" >> "$state_file.next"
fi
while IFS= read -r issue; do
  [ -n "$issue" ] || continue
  # Measurements can change while the underlying incident remains open.
  key="$(printf '%s' "$issue" | sed -E 's/[0-9]+%$/%/;s/(перезапускался:) [0-9]+$/\1/')"
  if printf '%s\n' "$previous" | sed -E 's/[0-9]+%$/%/;s/(перезапускался:) [0-9]+$/\1/' | grep -Fxq -- "$key"; then
    printf '%s\n' "$issue" >> "$state_file.next"
    continue
  fi
  first="$(awk -F '\t' -v key="$key" -v now="$now" '$3 == key && now >= $2 && now - $2 <= 600 {print $1}' "$history")"
  first="${first:-$now}"
  printf '%s\t%s\t%s\n' "$first" "$now" "$key" >> "$history.next"
  case "$issue" in
    'Критически заполнен диск:'*|'Диск заполнен на '*)
      if [ "$disk_level" -ge 2 ]; then delay=0; else delay=600; fi ;;
    'Mini App на iPhone:'*) delay=0 ;;
    'Контроль обслуживания — '*) delay=0 ;;
    'Нарушена ротация резервов или Docker в Telegram/MAX') delay=3600 ;;
    *) delay=600 ;;
  esac
  if [ $((now - first)) -ge "$delay" ]; then
    printf '%s\n' "$issue" >> "$state_file.next"
    new_issues="${new_issues}${new_issues:+
}$issue"
  fi
done <<EOF
$failures
EOF
mv "$history.next" "$history"
if [ -n "$new_issues" ]; then
  # The host tracks each case and milestone separately. Only fixed labels
  # may leave the host, with one line per category in a single check.
  new_issues="$(printf '%s\n' "$new_issues" | sed -E 's/ [|]case=[0-9a-f]{16}$//' | awk '!seen[$0]++')"
  send_alert "Твои рецепты: требуется внимание.
$new_issues"
fi
# A missing sample does not resolve a known purchase. Keep its receipts
# during probe outages, so recovery does not repeat the same warning.
if [ -f "$state_file" ] && [ "$purchase_sample" = unknown ]; then
  grep -E ' [|]case=[0-9a-f]{16}$' "$state_file" >> "$state_file.next" || true
fi
if [ "$disk_level" -gt "$disk_peak" ] && grep -Fxq -- "$disk_issue" "$state_file.next"; then
  disk_peak=$disk_level
fi
printf '%s %s %s\n' "$disk_peak" "$disk_since" "$now" > "$disk_state.next"
mv "$disk_state.next" "$disk_state"
mv "$state_file.next" "$state_file"
