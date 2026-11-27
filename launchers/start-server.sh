#!/bin/bash
# NEX-SCOPE — Linux/macOS launcher: starts Next.js server + scheduler worker.
#
# Usage: ./launchers/start-server.sh
#
# Required env (read from .env.local or your shell):
#   - SCHEDULER_WORKER_SECRET  (>= 16 chars) — shared secret between
#     the worker and /api/scheduler. If unset, the worker refuses to
#     start (intentional — we don't want a disabled worker to silently
#     skip cycles).
#   - JWT_SECRET                — for the Next.js server.
#   - DATABASE_URL              — Prisma SQLite path.
#
# Optional env:
#   - NEXSCOPE_BASE_URL         (default: http://127.0.0.1:3000)
#   - POLL_INTERVAL_SEC         (default: 60)
#   - PORT                      (default: 3000)
#
# Behavior:
#   - Starts `npm run start` (production) or `npm run dev` (if NODE_ENV=development).
#   - Starts scripts/scheduler-worker.js in the background.
#   - Forwards SIGTERM/SIGINT to both children.
#   - Exits 1 if SCHEDULER_WORKER_SECRET is missing.

set -e

cd "$(dirname "$0")/.."

# Load .env.local if present (for dev) — production should set env in
# the systemd unit / container.
if [ -f .env.local ]; then
  set -a
  . ./.env.local
  set +a
fi

if [ -z "${SCHEDULER_WORKER_SECRET}" ] || [ "${#SCHEDULER_WORKER_SECRET}" -lt 16 ] || [[ "${SCHEDULER_WORKER_SECRET}" == cambia-esto* ]]; then
  echo "[start-server] ERROR: SCHEDULER_WORKER_SECRET missing, too short (need >= 16 chars), or placeholder."
  echo "[start-server] Set it in .env.local or your environment before running this script."
  exit 1
fi

if [ "${NODE_ENV}" = "production" ]; then
  if [ -z "${JWT_SECRET}" ] || [ "${#JWT_SECRET}" -lt 32 ] || [[ "${JWT_SECRET}" == cambia-esto* ]] || [ "${JWT_SECRET}" = "build-placeholder" ]; then
    echo "[start-server] ERROR: JWT_SECRET missing, too short (<32 chars), or placeholder in production."
    echo "[start-server] Generate a secure random secret with: openssl rand -hex 32"
    exit 1
  fi
fi

PORT="${PORT:-3000}"
NODE_ENV="${NODE_ENV:-production}"
export NODE_ENV
export PORT
export SCHEDULER_WORKER_SECRET
export NEXSCOPE_BASE_URL="${NEXSCOPE_BASE_URL:-http://127.0.0.1:${PORT}}"
export POLL_INTERVAL_SEC="${POLL_INTERVAL_SEC:-60}"
# Tell instrumentation.ts NOT to spawn a second worker — we're
# managing it externally via this script.
export SCHEDULER_WORKER_EXTERNAL=1

echo "[start-server] NODE_ENV=$NODE_ENV PORT=$PORT"
echo "[start-server] starting Next.js server..."

if [ "$NODE_ENV" = "development" ]; then
  npm run dev &
else
  npm run start &
fi
SERVER_PID=$!

echo "[start-server] starting scheduler worker (poll=${POLL_INTERVAL_SEC}s)..."
node scripts/scheduler-worker.js &
WORKER_PID=$!

# Forward signals to both children.
trap "echo '[start-server] shutting down'; kill $SERVER_PID $WORKER_PID 2>/dev/null; exit 0" TERM INT

# Wait for either to exit.
wait -n $SERVER_PID $WORKER_PID
EXIT=$?
echo "[start-server] child exited with code $EXIT, shutting down"
kill $SERVER_PID $WORKER_PID 2>/dev/null || true
exit $EXIT
