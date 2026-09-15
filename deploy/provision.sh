#!/usr/bin/env bash
# One-time VPS setup for the Communication app. Run ON THE VPS as `ubuntu`.
#
#   DOMAIN=comm.skalable.fr DEPLOY_PUBKEY="ssh-ed25519 AAAA... deploy" bash provision.sh
#
# Idempotent: safe to re-run. Does NOT touch skalable-web.service,
# saas-web.service, client-manager-*.service, or their nginx sites.
set -euo pipefail

ROOT=/srv/communication
SHARED="${ROOT}/shared"
SERVICE=communication-web
DOMAIN="${DOMAIN:-}"
DEPLOY_PUBKEY="${DEPLOY_PUBKEY:-}"

echo "==> directories"
sudo mkdir -p "${ROOT}"
sudo chown ubuntu:ubuntu "${ROOT}"
mkdir -p "${ROOT}/releases" "${ROOT}/bin" "${ROOT}/migrator" "${ROOT}/units" \
         "${SHARED}" "${SHARED}/data" "${SHARED}/uploads" "${SHARED}/backups"
chmod 750 "${SHARED}/data" "${SHARED}/backups"

echo "==> sqlite3 (remote-deploy.sh snapshots the database with it)"
command -v sqlite3 >/dev/null || sudo apt-get install -y sqlite3

echo "==> environment file"
if [ ! -f "${SHARED}/env" ]; then
  cat > "${SHARED}/env" <<'ENVEOF'
# Read by communication-web.service (systemd EnvironmentFile).
#
# systemd's parser is simpler than dotenv's: one line per value, no `export`,
# no shell interpolation. Quotes ARE stripped.

# Outside the release directory, so a release swap cannot take it along.
DATABASE_URL=file:/srv/communication/shared/data/app.db

APP_BASE_URL=https://CHANGE_ME
LINKEDIN_REDIRECT_URI=https://CHANGE_ME/api/auth/linkedin/callback

LINKEDIN_CLIENT_ID=CHANGE_ME
LINKEDIN_CLIENT_SECRET=CHANGE_ME
LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED=false

BLUESKY_SERVICE_URL=https://bsky.social

# App login (see scripts/auth-credentials.ts). The hash uses ":" separators
# so that `set -a; . env` in remote-deploy.sh cannot expand part of it away.
AUTH_USERNAME=CHANGE_ME
AUTH_PASSWORD_HASH=CHANGE_ME
AUTH_SECRET=CHANGE_ME

# Single sign-on with the Skalable portal. Must equal the portal's
# AUTH_SECRET byte for byte; empty disables SSO and nothing changes.
PORTAL_AUTH_SECRET=
PORTAL_LOGIN_URL=https://saas.skalable.fr/login

# This deployment's id in the portal catalogue; per-user grants are
# checked against it.
PORTAL_TOOL_ID=communication

# Bearer token the timers present to POST /api/cron/publish-due (once a
# minute) and POST /api/cron/refresh-metrics (once an hour). Any 32+
# character random string:
#   openssl rand -base64 32
# Empty leaves both endpoints refusing everyone: scheduled posts wait for
# "Publish now" and metrics for "Refresh now".
SCHEDULER_SECRET=CHANGE_ME
ENVEOF
  echo "    created ${SHARED}/env -- FILL IN THE CHANGE_ME VALUES"
else
  echo "    ${SHARED}/env exists, left alone"
fi
chmod 600 "${SHARED}/env"

echo "==> deploy key"
if [ -n "${DEPLOY_PUBKEY}" ]; then
  mkdir -p ~/.ssh && chmod 700 ~/.ssh
  touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
  grep -qF "${DEPLOY_PUBKEY}" ~/.ssh/authorized_keys \
    || echo "${DEPLOY_PUBKEY}" >> ~/.ssh/authorized_keys
  echo "    installed"
else
  echo "    DEPLOY_PUBKEY not set, skipping"
fi

echo "==> sudoers for the deploy"
# remote-deploy.sh restarts the service over SSH, and installs any systemd
# unit that changed in the release (from ${ROOT}/units, shipped by the
# workflow). Grant exactly those commands, rather than relying on the box's
# current blanket passwordless sudo. Every argument is spelled out: sudo
# 1.9.10+ rejects wildcards in command arguments, so the units are listed one
# by one and must match remote-deploy.sh's invocations byte for byte.
UNITS="communication-web.service communication-scheduler.service communication-scheduler.timer communication-metrics.service communication-metrics.timer"
install_rules=""
for unit in ${UNITS}; do
  install_rules="${install_rules}, /usr/bin/install -m 644 -o root -g root ${ROOT}/units/${unit} /etc/systemd/system/${unit}"
done
sudoers_tmp="$(mktemp)"
cat > "${sudoers_tmp}" <<SUDOEOF
ubuntu ALL=(root) NOPASSWD: /usr/bin/systemctl restart ${SERVICE}, /usr/bin/systemctl status ${SERVICE}
ubuntu ALL=(root) NOPASSWD: /usr/bin/systemctl daemon-reload, /usr/bin/systemctl enable --now communication-scheduler.timer communication-metrics.timer, /usr/bin/systemctl restart communication-scheduler.timer, /usr/bin/systemctl restart communication-metrics.timer
ubuntu ALL=(root) NOPASSWD: ${install_rules#, }
SUDOEOF
# Validate BEFORE it lands in sudoers.d: a file with a syntax error there is
# ignored with a warning on every sudo, or worse, and would sit until noticed.
sudo visudo -c -q -f "${sudoers_tmp}"
sudo install -m 440 -o root -g root "${sudoers_tmp}" /etc/sudoers.d/communication-deploy
rm -f "${sudoers_tmp}"
sudo visudo -c -q

echo "==> systemd units"
sudo cp "$(dirname "$0")/communication-web.service" "/etc/systemd/system/${SERVICE}.service"
sudo cp "$(dirname "$0")/communication-scheduler.service" /etc/systemd/system/
sudo cp "$(dirname "$0")/communication-scheduler.timer" /etc/systemd/system/
sudo cp "$(dirname "$0")/communication-metrics.service" /etc/systemd/system/
sudo cp "$(dirname "$0")/communication-metrics.timer" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE}"
# The timers only fire once the web service is up; enabling them before the
# first release exists is harmless (the unit fails, the next tick retries).
sudo systemctl enable --now communication-scheduler.timer
sudo systemctl enable --now communication-metrics.timer

echo "==> nginx site"
# Only install once the certificate exists. nginx-communication.conf references
# /etc/letsencrypt/live/<domain>/, so installing it early makes `nginx -t` fail,
# and a failed reload would take every other site on the box down too.
#
# The existence test must run through sudo: /etc/letsencrypt/live is 0700
# root:root, so a plain `[ -d ... ]` as ubuntu is false even when the
# certificate is right there -- which silently skips this step forever.
if [ -z "${DOMAIN}" ]; then
  echo "    DOMAIN not set, skipping"
elif ! sudo test -d "/etc/letsencrypt/live/${DOMAIN}"; then
  echo "    no certificate for ${DOMAIN} yet, skipping -- see DEPLOYMENT.md, 'TLS ordering'"
else
  sed "s/comm\.skalable\.fr/${DOMAIN}/g" "$(dirname "$0")/nginx-communication.conf" \
    | sudo tee /etc/nginx/sites-available/communication >/dev/null
  sudo ln -sfn /etc/nginx/sites-available/communication /etc/nginx/sites-enabled/
  sudo nginx -t && sudo systemctl reload nginx
  echo "    installed and reloaded"
fi

echo
echo "done. next: fill in ${SHARED}/env, then push to main."
