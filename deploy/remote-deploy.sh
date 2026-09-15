#!/usr/bin/env bash
# Runs ON THE VPS, invoked by .github/workflows/deploy.yml after
# the release artifact has been rsynced into place.
#
# Required env: REMOTE_ROOT SERVICE PORT SHA
set -euo pipefail

: "${REMOTE_ROOT:?}" "${SERVICE:?}" "${PORT:?}" "${SHA:?}"

SHARED="${REMOTE_ROOT}/shared"
RELEASE="${REMOTE_ROOT}/releases/${SHA}"
PREVIOUS="$(readlink -f "${REMOTE_ROOT}/current" 2>/dev/null || true)"

[ -f "${RELEASE}/server.js" ] || { echo "no server.js in ${RELEASE}"; exit 1; }

# User media lives outside the release, so a swap (and rsync --delete) cannot
# take it along. The app writes to <cwd>/public/uploads; this points that at
# shared storage.
rm -rf "${RELEASE}/public/uploads"
ln -s "${SHARED}/uploads" "${RELEASE}/public/uploads"

# Back up before migrating. VACUUM INTO is safe against a running writer;
# a plain cp of a live SQLite file can capture a torn write.
if [ -f "${SHARED}/data/app.db" ]; then
  mkdir -p "${SHARED}/backups"
  sqlite3 "${SHARED}/data/app.db" "VACUUM INTO '${SHARED}/backups/pre-${SHA}.db'"
  ls -1t "${SHARED}/backups"/pre-*.db 2>/dev/null | tail -n +11 | xargs -r rm --
fi

# Migrate before the swap, so new code never meets an old schema.
set -a; . "${SHARED}/env"; set +a
( cd "${REMOTE_ROOT}/migrator" && node node_modules/prisma/build/index.js migrate deploy )

ln -sfn "${RELEASE}" "${REMOTE_ROOT}/current"
sudo systemctl restart "${SERVICE}"

# Hit /login rather than /: it is the one route the proxy lets through, and a
# 200 there proves the app rendered a page. "/" only ever 307s to /login now,
# which curl treats as success even if rendering is broken.
ok=""
for _ in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/login" || true)
  if [ "$code" = "200" ]; then ok=1; break; fi
  sleep 2
done

if [ -z "$ok" ]; then
  echo "health check failed: /login on :${PORT} did not return 200" >&2
  journalctl -u "${SERVICE}" -n 40 --no-pager || true
  if [ -n "${PREVIOUS}" ] && [ -d "${PREVIOUS}" ] && [ "${PREVIOUS}" != "${RELEASE}" ]; then
    echo "rolling back to ${PREVIOUS}" >&2
    ln -sfn "${PREVIOUS}" "${REMOTE_ROOT}/current"
    sudo systemctl restart "${SERVICE}"
  fi
  exit 1
fi

echo "deployed ${SHA}"

# Keep the last 5 releases so a rollback target always exists.
ls -1dt "${REMOTE_ROOT}/releases"/*/ 2>/dev/null | tail -n +6 | xargs -r rm -rf --
