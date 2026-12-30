#!/usr/bin/env bash
set -euo pipefail

cleanup() {
  kill "${UVICORN_PID:-}" "${NEXT_PID:-}" 2>/dev/null || true
  wait "${UVICORN_PID:-}" "${NEXT_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

cd /app/backend
uvicorn app.main:app --host 127.0.0.1 --port 8000 &
UVICORN_PID=$!

cd /app/frontend
HOSTNAME="0.0.0.0" PORT="${PORT:-8080}" node server.js &
NEXT_PID=$!

set +e
wait -n "${UVICORN_PID}" "${NEXT_PID}"
EXIT_CODE=$?
set -e

exit "${EXIT_CODE}"
