#!/usr/bin/env bash
# 計算の答え合わせとログイン周り：給料・請求の金額や、ログインの守りを確かめるテスト（scripts/smoke-*.mjs）を、まとめて動かす。
#   bash scripts/guards/calc.sh 給料|契約と単価|請求と手当|ログイン|お知らせ   （後ろにテストの名前を付けると、それだけ）
# ・DBは一時フォルダに新しく作り、終わったら消す（ポート5432と3000が空いている時だけ動く）
# ・テストには日付を書いたものがあるので、DB・アプリ・ブラウザの「今日」を GUARD_TODAY に合わせる
set -euo pipefail
cd "$(dirname "$0")/../.."

case "${1:-}" in
  給料) TESTS="overtime holiday-rates hourly-rounding daily-payroll payroll payroll-weekly payroll-deductions payroll-missed-shifts payroll-monthly-remove workreport-overnight-shift paid-leave transfer-list paid-check" ;;
  契約と単価) TESTS="base-wage-follow closing-day rate-versioning rate-no-charge staff-rate-history staff-rate-versioning staff-task-rate-payroll staff-task-rate-end inhouse-task-and-wage-revision workplace-transfer task-name-rate-split" ;;
  請求と手当) TESTS="allowances allowance-deduction allowance-scope staff-company-allowances staff-cancel-fee invoice-unbilled-earlier invoice-missing-shifts invoice-grouping invoice-custom-lines-edit staff-invoices staff-invoice-deduction staff-invoice-month company-staff-invoices team-finance" ;;
  ログイン) TESTS="login-guards account-security magic-link-auth login-code signup-codes invite invite-login-flow" ;;
  お知らせ) TESTS="staff-notice-kinds shift-note return-order-notices shift-release-notice shift-time-change bulk-shift-time recruitment-announcement announcement-pinned staff-payslips promo promo-favorites" ;;
  *) echo "使い方：calc.sh 給料|契約と単価|請求と手当|ログイン|お知らせ [テストの名前…]"; exit 2 ;;
esac
shift
[ $# -gt 0 ] && TESTS="$*"

for port in 5432 3000; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "ポート$port を別のものが使っています。止めてから動かしてください（消えては困るDBに触らないため）"
    exit 2
  fi
done
FAKE=$(ls /usr/lib/*/faketime/libfaketimeMT.so.1 2>/dev/null | head -1 || true)
[ -n "$FAKE" ] || { echo "faketime が要ります（apt-get install faketime）"; exit 2; }
PG=$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)

OFFSET=$(( $(date -u -d "${GUARD_TODAY:-2026-12-16} 01:00:00" +%s) - $(date -u +%s) ))
WORK=$(mktemp -d)
chmod 755 "$WORK"
# PostgreSQL は root では動かないので、その時は postgres の人で動かす
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
[ "$(id -u)" = 0 ] && chown postgres "$WORK"
APP=
cleanup() {
  [ -n "$APP" ] && kill -- "-$APP" 2>/dev/null || true
  as_pg "$PG/pg_ctl" -D "$WORK/db" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

mkdir "$WORK/fonts"
for url in $(grep -rhoE 'https://fonts\.gstatic\.com/[^"]+' src/lib/pdf | sort -u); do
  curl -sSf --retry 3 -o "$WORK/fonts/$(basename "$url")" "$url"
done

export TZ=UTC
as_pg "$PG/initdb" -D "$WORK/db" -U postgres -A trust >/dev/null
fake=(env "LD_PRELOAD=$FAKE" "FAKETIME=${OFFSET}s" FAKETIME_DONT_FAKE_MONOTONIC=1)
[ "$OFFSET" -ge 0 ] && fake[2]="FAKETIME=+${OFFSET}s"
as_pg "${fake[@]}" "$PG/pg_ctl" -D "$WORK/db" -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories=$WORK -c fsync=off" -l "$WORK/pg.log" -w start >/dev/null
"$PG/createdb" -h localhost -U postgres teera

export DATABASE_URL=postgresql://postgres@localhost:5432/teera AUTH_SECRET=calc-check CRON_SECRET=calc-check AUTH_TRUST_HOST=true
npx prisma migrate deploy >/dev/null
# プッシュ通知の鍵（その場で作る、使い捨てのもの）。無いと通知を送ろうとしないので、確かめられない
eval "$(node -e 'const k = require("web-push").generateVAPIDKeys(); console.log(`export VAPID_PUBLIC_KEY=${k.publicKey} VAPID_PRIVATE_KEY=${k.privateKey}`)')"
# 登録のメールは送られず、このログに出る。テストはここからリンクを拾う
setsid env GUARD_FONTS="$WORK/fonts" NODE_OPTIONS="--require $PWD/scripts/guards/_fonts.cjs" "${fake[@]}" npx next dev >/tmp/nextdev.log 2>&1 &
APP=$!
for _ in $(seq 60); do curl -sf -o /dev/null localhost:3000/login && break; sleep 1; done

failed=0
for t in $TESTS; do
  start=$SECONDS
  if GUARD_CLOCK_OFFSET=$OFFSET timeout 240 "${fake[@]}" node --import ./scripts/guards/_browser.mjs "scripts/smoke-$t.mjs" >"$WORK/$t.log" 2>&1; then
    echo "OK   $t（$(grep -c '^OK' "$WORK/$t.log")件・$((SECONDS - start))秒）"
  else
    failed=$((failed + 1))
    echo "FAIL $t（$((SECONDS - start))秒）"
    grep -v '^OK' "$WORK/$t.log" | head -30 | sed 's/^/       /'
  fi
done
[ "$failed" = 0 ] && echo "答え合わせ：全部合っています" || { echo "答え合わせ：$failed 本が合いません"; exit 1; }
