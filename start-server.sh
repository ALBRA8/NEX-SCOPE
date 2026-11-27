#!/bin/bash
# NEX-SCOPE — root entry point for the sandbox / systemd / Docker.
# Delegates to launchers/start-server.sh which starts BOTH the Next.js
# server and the scheduler worker.
#
# If you just want the Next.js server without the worker (e.g. for a
# quick test), call `npm run start` directly instead.

cd "$(dirname "$0")"
exec ./launchers/start-server.sh
