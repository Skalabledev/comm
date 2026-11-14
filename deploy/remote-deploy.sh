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
# VACUUM INTO refuses to overwrite, and a re-run of the workflow (manual
# dispatch) deploys the same sha again, so drop the earlier snapshot first:
# the one taken now, just before this migrate, is the one a rollback wants.
if [ -f "${SHARED}/data/app.db" ]; then
  mkdir -p "${SHARED}/backups"
  rm -f "${SHARED}/backups/pre-${SHA}.db"
  sqlite3 "${SHARED}/data/app.db" "VACUUM INTO '${SHARED}/backups/pre-${SHA}.db'"
  # Whole-database copies: for ubuntu's eyes only, whatever the umask.
  chmod 600 "${SHARED}/backups"/pre-*.db
  ls -1t "${SHARED}/backups"/pre-*.db 2>/dev/null | tail -n +11 | xargs -r rm --
fi

# Migrate before the swap, so new code never meets an old schema.
# The settings are in /etc/communication/env (root:ubuntu 0640) once
# provision.sh has moved them there; until then, the old ${SHARED}/env. Present
# but unreadable fails here, on purpose: never fall back to a stale copy.
ENV_FILE=/etc/communication/env
if [ ! -e "${ENV_FILE}" ] && [ ! -L "${ENV_FILE}" ]; then
  ENV_FILE="${SHARED}/env"
  echo "note: /etc/communication/env missing, reading ${ENV_FILE} -- re-run deploy/provision.sh (DEPLOYMENT.md section 2)"
fi
set -a
# shellcheck source=/dev/null
. "${ENV_FILE}"
set +a
( cd "${REMOTE_ROOT}/migrator" && node node_modules/prisma/build/index.js migrate deploy )

# Deploys install no systemd unit and reload nothing: provision.sh installs
# the units, as root, from a reviewed checkout. The deploy user's only
# password-free sudo is `systemctl restart communication-web`
# (/etc/sudoers.d/communication-deploy) -- anything it could stage for root to
# install would make it root. -n: fail at once rather than wait for a password.
echo "systemd units: not touched by deploys -- installed by deploy/provision.sh (DEPLOYMENT.md section 2)"

ln -sfn "${RELEASE}" "${REMOTE_ROOT}/current"
if ! sudo -n systemctl restart "${SERVICE}"; then
  # Either sudo refused (the rule must allow exactly this command without a
  # password, DEPLOYMENT.md section 2) or systemctl failed. Nothing is known
  # about what runs now -- the old process, or nothing. Point current back at
  # the previous release, which a deploy did verify, so that the next start
  # (Restart=always, a reboot, a manual restart) runs that one and not this
  # unverified release. The database is already migrated either way.
  echo "could not restart ${SERVICE}" >&2
  if [ -n "${PREVIOUS}" ] && [ -d "${PREVIOUS}" ] && [ "${PREVIOUS}" != "${RELEASE}" ]; then
    ln -sfn "${PREVIOUS}" "${REMOTE_ROOT}/current"
  fi
  exit 1
fi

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
    sudo -n systemctl restart "${SERVICE}"
  fi
  exit 1
fi

echo "deployed ${SHA}"

# Keep the last 5 releases so a rollback target always exists.
ls -1dt "${REMOTE_ROOT}/releases"/*/ 2>/dev/null | tail -n +6 | xargs -r rm -rf --
