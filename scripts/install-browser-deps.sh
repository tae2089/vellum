#!/usr/bin/env bash
# install-browser-deps.sh <browser...>: Playwright's system packages, tried again when apt hangs.
# A stalled package mirror once held a job until its 15 minute limit; the step usually takes 25s.
set -uo pipefail

ATTEMPTS=3
LIMIT_SECONDS="${BROWSER_DEPS_LIMIT_SECONDS:-120}"

for attempt in $(seq 1 "$ATTEMPTS"); do
  if timeout --kill-after=10 "$LIMIT_SECONDS" pnpm exec playwright install-deps "$@"; then
    exit 0
  fi
  echo "::warning::Installing system packages for $* failed or took over ${LIMIT_SECONDS}s (attempt $attempt of $ATTEMPTS)."
  # apt runs as root and may outlive the command, still holding the package lock.
  sudo pkill -KILL -x 'apt-get|apt|dpkg' || true
  sudo dpkg --configure -a || true
  sleep 5
done

echo "::error::System packages for $* could not be installed."
exit 1
