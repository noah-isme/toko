#!/usr/bin/env bash
# Runs the real-API order-flow Playwright spec against a freshly built toko-api.
#
# The same script is the GitHub Actions job (.github/workflows/real-api-e2e.yml)
# and its local reproduction:
#
#   DATABASE_URL=postgres://postgres:postgres@localhost:5432/toko?sslmode=disable \
#     scripts/ci/real-api-e2e.sh
#
# It migrates DATABASE_URL, builds and starts toko-api on API_PORT, and lets the
# Playwright webServer start `pnpm dev` on WEB_PORT with its own Next distDir, so
# it does not collide with a developer's running API or `next dev`.
#
# Environment (defaults are the local ones; CI overrides ports, Redis and distDir):
#   TOKO_API_DIR    ../toko-api (relative to this repo's root)
#   API_PORT        58082        WEB_PORT   3100
#   DATABASE_URL    required     REDIS_URL  redis://localhost:6379/3
#   MIDTRANS_KEY    ci-midtrans-key (API MIDTRANS_SERVER_KEY = spec webhook key)
#   SPEC            tests/e2e/order-flow-real-api.spec.ts
#   API_LOG         ${RUNNER_TEMP:-/tmp}/toko-api.log
#   NEXT_DIST_DIR   .next-real-api-e2e
#   ALLOW_LOCAL_PORTS=1 allows API_PORT 8080/58081 and WEB_PORT 3000 (CI only).
#
# Exit codes: 2 = refused to start (bad port or port already listening),
# otherwise the exit code of the failing step (Playwright's on test failures).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
WEB_DIR=$(pwd)

TOKO_API_DIR=${TOKO_API_DIR:-../toko-api}
API_PORT=${API_PORT:-58082}
WEB_PORT=${WEB_PORT:-3100}
REDIS_URL=${REDIS_URL:-redis://localhost:6379/3}
MIDTRANS_KEY=${MIDTRANS_KEY:-ci-midtrans-key}
SPEC=${SPEC:-tests/e2e/order-flow-real-api.spec.ts}
API_LOG=${API_LOG:-${RUNNER_TEMP:-/tmp}/toko-api.log}
NEXT_DIST_DIR=${NEXT_DIST_DIR:-.next-real-api-e2e}
ALLOW_LOCAL_PORTS=${ALLOW_LOCAL_PORTS:-0}

if [ -z "${DATABASE_URL:-}" ]; then
  echo "real-api-e2e: DATABASE_URL is required" >&2
  exit 2
fi
if [ ! -d "$TOKO_API_DIR" ]; then
  echo "real-api-e2e: TOKO_API_DIR=$TOKO_API_DIR not found" >&2
  exit 2
fi
TOKO_API_DIR=$(cd "$TOKO_API_DIR" && pwd)

if [ "$ALLOW_LOCAL_PORTS" != "1" ]; then
  # :8080 belongs to an unrelated local project, :58081 is the developer's own
  # API and :3000 the developer's web/dashboard. CI sets ALLOW_LOCAL_PORTS=1.
  case "$API_PORT" in
    8080 | 58081)
      echo "real-api-e2e: refusing API_PORT=$API_PORT (set ALLOW_LOCAL_PORTS=1 to allow)" >&2
      exit 2
      ;;
  esac
  if [ "$WEB_PORT" = "3000" ]; then
    echo "real-api-e2e: refusing WEB_PORT=3000 (set ALLOW_LOCAL_PORTS=1 to allow)" >&2
    exit 2
  fi
fi

port_listening() {
  local port=$1
  if command -v ss >/dev/null 2>&1; then
    [ -n "$(ss -Hltn "sport = :$port" 2>/dev/null)" ]
  else
    nc -z localhost "$port" >/dev/null 2>&1
  fi
}

for port in "$API_PORT" "$WEB_PORT"; do
  if port_listening "$port"; then
    echo "real-api-e2e: port $port is already listening; stop that process or pick another API_PORT/WEB_PORT" >&2
    exit 2
  fi
done

echo "real-api-e2e: NOTICE: $DATABASE_URL will be migrated and receives test users and orders"
echo "real-api-e2e: (with the local dev DATABASE_URL this is your development database)."
echo "real-api-e2e: API :$API_PORT, web :$WEB_PORT, Redis $REDIS_URL, distDir $NEXT_DIST_DIR, API log $API_LOG"

TMP=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/real-api-e2e.XXXXXX")
API_PID=""

# Next rewrites tsconfig.json and next-env.d.ts for a custom distDir; restore them.
cp tsconfig.json "$TMP/tsconfig.json"
cp next-env.d.ts "$TMP/next-env.d.ts"

restore_files() {
  cp "$TMP/tsconfig.json" "$WEB_DIR/tsconfig.json"
  cp "$TMP/next-env.d.ts" "$WEB_DIR/next-env.d.ts"
}

cleanup() {
  local status=$?
  if [ -n "$API_PID" ] && kill -0 "$API_PID" 2>/dev/null; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
  restore_files
  rm -rf "$TMP"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export DATABASE_URL REDIS_URL

echo "real-api-e2e: migrating"
(cd "$TOKO_API_DIR" && go run ./cmd/migrate up)

echo "real-api-e2e: building toko-api"
(cd "$TOKO_API_DIR" && go build -o "$TMP/toko-api" ./cmd/api)

echo "real-api-e2e: starting toko-api on :$API_PORT"
mkdir -p "$(dirname "$API_LOG")"
# Process env wins over toko-api/.env (godotenv does not override), including PORT.
# The redirection keeps $! pointing at the API itself, not at tee.
(
  cd "$TOKO_API_DIR"
  exec env \
    APP_ENV=development \
    PORT="$API_PORT" \
    DATABASE_URL="$DATABASE_URL" \
    REDIS_URL="$REDIS_URL" \
    JWT_SECRET=ci-jwt-secret-change-me \
    SECURITY_CSRF_ENABLED=true \
    PAYMENT_PROVIDER=stub \
    MIDTRANS_SERVER_KEY="$MIDTRANS_KEY" \
    SHIPPING_PROVIDER=rajaongkir-mock \
    SHIPPING_WEBHOOK_SECRET=ci-shipping-secret \
    NOTIFY_EMAIL_ENABLED=false \
    RATE_LIMIT_GLOBAL_MAX=100000 \
    RATE_LIMIT_USER_MAX=100000 \
    RATE_LIMIT_IP_MAX=100000 \
    RATE_LIMIT_LOGIN_MAX=100000 \
    RESERVATION_SWEEP_INTERVAL_SEC=0 \
    CORS_ALLOWED_ORIGINS="http://localhost:$WEB_PORT" \
    "$TMP/toko-api"
) > >(tee "$API_LOG") 2>&1 &
API_PID=$!
echo "real-api-e2e: API_PID=$API_PID"

healthy=0
for _ in $(seq 1 60); do
  if ! kill -0 "$API_PID" 2>/dev/null; then
    echo "real-api-e2e: toko-api exited during startup; see $API_LOG" >&2
    exit 1
  fi
  if curl -fsS "http://localhost:$API_PORT/health/live" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done
if [ "$healthy" != "1" ]; then
  echo "real-api-e2e: toko-api not healthy on :$API_PORT after 60s; see $API_LOG" >&2
  exit 1
fi
echo "real-api-e2e: toko-api is live"

echo "real-api-e2e: running $SPEC"
PORT="$WEB_PORT" \
  NEXT_DIST_DIR="$NEXT_DIST_DIR" \
  PLAYWRIGHT_BASE_URL="http://localhost:$WEB_PORT" \
  NEXT_PUBLIC_API_URL="http://localhost:$API_PORT/api/v1" \
  NEXT_PUBLIC_API_MOCKING=false \
  PLAYWRIGHT_MIDTRANS_SERVER_KEY="$MIDTRANS_KEY" \
  pnpm e2e:real-api "$SPEC"

restore_files
dirty=$(git status --porcelain -- tsconfig.json next-env.d.ts)
if [ -n "$dirty" ]; then
  echo "real-api-e2e: tsconfig.json/next-env.d.ts changed:" >&2
  echo "$dirty" >&2
  exit 1
fi
echo "real-api-e2e: done"
