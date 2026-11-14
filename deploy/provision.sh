#!/usr/bin/env bash
# One-time VPS setup for the Communication app. Run ON THE VPS as `ubuntu`,
# from a clean checkout of this repository at origin/main, cloned with a
# read-only key of the box's own (DEPLOYMENT.md section 2, "On the box"):
#
#   cd ~/comm && git pull --ff-only && DOMAIN=comm.skalable.fr DEPLOY_PUBKEY="ssh-ed25519 AAAA... deploy" ./deploy/provision.sh
#
# Idempotent: safe to re-run. Does NOT touch skalable-web.service,
# saas-web.service, client-manager-*.service, or their nginx sites.
#
# It is also the ONLY thing that installs or updates the systemd units (web,
# scheduler, metrics, backup, LinkedIn check), the sudoers rule, the nightly
# backup (backup.sh, /etc/communication, /etc/skalable,
# /var/backups/communication) and the LinkedIn check (linkedin-check.sh, the
# comm-check user): deploys install none of them. Re-run it after a change to any of those.
# See DEPLOYMENT.md sections 2 and 6.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Much of what follows lands as root -- the sudoers rule, the units, the
# backup script that runs every night. So install only what is committed, and
# say which commit: a stray edit in the checkout would otherwise be installed
# as root without anyone having reviewed it.
command -v git >/dev/null 2>&1 || { echo "git is required (to check ${REPO})" >&2; exit 1; }
# --show-toplevel, not just "inside some repository": a copy of deploy/
# dropped inside an unrelated checkout must not pass for this one.
if [ "$(git -C "${REPO}" rev-parse --show-toplevel 2>/dev/null)" != "$(cd "${REPO}" && pwd -P)" ] \
   || ! git -C "${REPO}" rev-parse --verify -q HEAD >/dev/null; then
  echo "${REPO} is not a git checkout -- clone the repository and run this from it" >&2
  exit 1
fi
if ! git -C "${REPO}" diff --quiet HEAD --; then
  echo "${REPO} has uncommitted changes to tracked files:" >&2
  git -C "${REPO}" status --short --untracked-files=no >&2
  echo "Refusing to install them as root. Commit, stash or 'git checkout -- .' first." >&2
  exit 1
fi
# Clean is not enough: ubuntu owns this checkout and can commit to it, so a
# commit made here (by hand, or by whoever got hold of ubuntu) would pass the
# test above and be installed as root. Compare with what GitHub has on main;
# anything else is shown, and installed only on an explicit confirmation typed
# at the terminal. (ubuntu could also repoint `origin` -- hence its URL is
# printed: check it, and check the sha against GitHub.)
head="$(git -C "${REPO}" rev-parse HEAD)"
origin_url="$(git -C "${REPO}" remote get-url origin 2>/dev/null || echo '(no origin)')"
echo "==> checkout ${REPO} at ${head}"
echo "    origin: ${origin_url}"
# How that URL is actually reached: an sshCommand or a url.*.insteadOf in the
# checkout's config could send the fetch below somewhere else entirely.
git -C "${REPO}" config --get-regexp '^(core\.sshcommand|url\.)' | sed 's/^/    git config: /' || true
echo "    ubuntu controls this checkout and its config: the real check is, from YOUR machine,"
echo "      git ls-remote git@github.com:Skalabledev/comm.git refs/heads/main   (same sha as above)"
if ! git -C "${REPO}" fetch -q origin main; then
  echo "could not fetch origin/main -- cannot compare ${head} with it" >&2
  mismatch="fetch failed"
elif [ "$(git -C "${REPO}" rev-parse FETCH_HEAD)" != "${head}" ]; then
  upstream="$(git -C "${REPO}" rev-parse FETCH_HEAD)"
  echo "HEAD ${head} is NOT origin/main ${upstream}:" >&2
  echo "  commits here and not on origin/main:" >&2
  git -C "${REPO}" log --oneline "${upstream}..${head}" | sed 's/^/    /' >&2
  echo "  commits on origin/main and not here:" >&2
  git -C "${REPO}" log --oneline "${head}..${upstream}" | sed 's/^/    /' >&2
  mismatch="HEAD differs from origin/main"
else
  mismatch=""
fi
if [ -n "${mismatch}" ]; then
  # From the terminal only: a pipe or a script cannot say yes for you, and
  # with no terminal at all this fails, which is the safe answer.
  printf 'Install %s anyway (%s)? Type its first 12 characters to confirm: ' "${head}" "${mismatch}" >&2
  read -r answer < /dev/tty || answer=""
  if [ "${answer}" != "${head:0:12}" ]; then
    echo "not confirmed -- nothing installed" >&2
    exit 1
  fi
fi
echo "==> installing from ${REPO} at ${head}"

# Everything below that lands as root is read ONCE, here, from the git objects
# of ${head} -- never from the working tree -- into a directory only root can
# read (sudo mktemp -d: root, 0700), and installed from there only. The working
# tree is ubuntu's: a file changed after the checks above, or a committed
# symlink (deploy/x.service -> /etc/shadow), would otherwise be copied as root.
# ubuntu also owns .git/objects, so each object read is re-hashed and must
# match its id: the commit, the trees down to deploy/, and every file. What is
# installed is then exactly ${head}, unless ubuntu itself is compromised: it
# owns this script, its checkout and its PATH (a fake git would pass these
# checks). Against that, only the admin's own `git ls-remote` comparison, made
# from a healthy ubuntu account, counts -- see DEPLOYMENT.md.
STAGE="$(sudo mktemp -d)"
trap 'sudo rm -rf -- "${STAGE}"' EXIT
staging_fail() { echo "refusing to install: $*" >&2; exit 1; }
# stage_object <type> <id> <file in STAGE>: copies the object, then checks
# the copy (not a second read) hashes back to <id>.
stage_object() {
  git -C "${REPO}" cat-file "$1" "$2" | sudo tee "${STAGE}/$3" >/dev/null
  [ "$(sudo cat "${STAGE}/$3" | git -C "${REPO}" hash-object -t "$1" --stdin)" = "$2" ] \
    || staging_fail "git object $2 ($1) does not match its id -- ${REPO}/.git was altered"
}
# stage_tree <id> <file in STAGE>: its listing, checked by rebuilding the tree
# from that listing (git mktree) and comparing ids.
stage_tree() {
  git -C "${REPO}" ls-tree "$1" | sudo tee "${STAGE}/$2" >/dev/null
  [ "$(sudo cat "${STAGE}/$2" | git -C "${REPO}" mktree --missing)" = "$1" ] \
    || staging_fail "git tree $1 does not match its id -- ${REPO}/.git was altered"
}
stage_object commit "${head}" .commit
root_tree="$(sudo sed -n '1s/^tree \([0-9a-f]\{40,64\}\)$/\1/p' "${STAGE}/.commit")"
[ -n "${root_tree}" ] || staging_fail "cannot read the tree of ${head}"
stage_tree "${root_tree}" .tree-root
deploy_tree="$(sudo awk -F '\t' '$2 == "deploy" { split($1, a, " "); if (a[1] == "040000" && a[2] == "tree") print a[3] }' "${STAGE}/.tree-root")"
[ -n "${deploy_tree}" ] || staging_fail "no deploy/ directory in ${head}"
stage_tree "${deploy_tree}" .tree-deploy
# stage_file <name in deploy/> <git mode>: a regular file of exactly that
# mode (100644, or 100755) -- a symlink (120000) or a submodule is refused.
stage_file() {
  local entry
  entry="$(sudo awk -F '\t' -v n="$1" '$2 == n { print $1 }' "${STAGE}/.tree-deploy")"
  [ -n "${entry}" ] || staging_fail "deploy/$1 is not in ${head}"
  # mode, type, id: split on purpose.
  # shellcheck disable=SC2086
  set -- "$1" "$2" ${entry}
  [ "$4" = blob ] || staging_fail "deploy/$1 is a $4, not a file"
  [ "$3" = "$2" ] || staging_fail "deploy/$1 has mode $3 in git, expected $2 (a symlink is 120000)"
  stage_object blob "$5" "$1"
}
for name in communication-web.service \
            communication-scheduler.service communication-scheduler.timer \
            communication-metrics.service communication-metrics.timer \
            communication-backup.service communication-backup.timer \
            communication-linkedin-check.service communication-linkedin-check.timer \
            communication-linkedin-alert.service \
            nginx-communication.conf; do
  stage_file "${name}" 100644
done
stage_file backup.sh 100755
stage_file linkedin-check.sh 100755
echo "    staged from git objects of ${head} into ${STAGE} (root 0700)"

ROOT=/srv/communication
SHARED="${ROOT}/shared"
SERVICE=communication-web
DOMAIN="${DOMAIN:-}"
# Written into the nginx config as root through sed: hostnames only.
if [ -n "${DOMAIN}" ] && ! [[ "${DOMAIN}" =~ ^[a-z0-9.-]+$ ]]; then
  echo "DOMAIN must be a plain lower-case hostname, got: ${DOMAIN}" >&2
  exit 1
fi
DEPLOY_PUBKEY="${DEPLOY_PUBKEY:-}"

echo "==> directories"
sudo mkdir -p "${ROOT}"
sudo chown ubuntu:ubuntu "${ROOT}"
mkdir -p "${ROOT}/releases" "${ROOT}/bin" "${ROOT}/migrator" \
         "${SHARED}" "${SHARED}/data" "${SHARED}/uploads" "${SHARED}/backups"
chmod 750 "${SHARED}/data" "${SHARED}/backups"
# Where deploys used to stage units for a password-free root install. Nothing
# reads it any more; the sudoers rule below no longer names it.
if [ -e "${ROOT}/units" ] || [ -L "${ROOT}/units" ]; then
  rm -rf "${ROOT}/units"
  echo "    removed ${ROOT}/units (units are no longer staged by deploys)"
fi

echo "==> sqlite3 (remote-deploy.sh and the nightly backup snapshot the database with it)"
command -v sqlite3 >/dev/null || sudo apt-get install -y sqlite3

# age encrypts the off-box copy of the nightly backup (DEPLOYMENT.md section
# 6). It is in Ubuntu's universe component from 22.04 on; on a release or
# mirror without it, say so rather than fail the whole provision -- it is only
# needed once an off-box destination is configured.
echo "==> age (encrypts the off-box backup copy)"
if command -v age >/dev/null 2>&1; then
  echo "    present"
elif apt-cache show age >/dev/null 2>&1; then
  sudo apt-get install -y age
else
  echo "    WARNING: no 'age' package in the configured apt sources -- the off-box"
  echo "    backup copy will refuse to run until age is installed (DEPLOYMENT.md section 6)"
fi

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

# install_unit <file in deploy/> -- installs it into /etc/systemd/system as
# root 0644 if it differs from what is there, and records it in
# changed_units. From ${STAGE} only (see above).
changed_units=""
install_unit() {
  local name="$1"
  if sudo cmp -s "${STAGE}/${name}" "/etc/systemd/system/${name}"; then
    echo "    ${name} unchanged"
  else
    sudo install -m 644 -o root -g root "${STAGE}/${name}" "/etc/systemd/system/${name}"
    echo "    ${name} installed"
    changed_units="${changed_units} ${name}"
  fi
}
unit_changed() {
  case " ${changed_units} " in *" $1 "*) return 0 ;; esac
  return 1
}

echo "==> sudoers for the deploy"
# remote-deploy.sh's only privileged step is restarting the web service over
# SSH; that one command is all the deploy user gets without a password -- ubuntu's general sudo asks for one. Units are installed by this
# script alone: a rule letting the deploy install a unit staged where ubuntu
# can write would let any ubuntu key put a User=root unit in place, that is,
# become root. Must match remote-deploy.sh's invocation byte for byte
# (`sudo -n systemctl restart communication-web`, systemctl resolved through
# secure_path to /usr/bin/systemctl).
SUDOERS=/etc/sudoers.d/communication-deploy
# Built in ${STAGE} (root 0700): ubuntu cannot swap its content between the
# check below and the install.
sudoers_tmp="${STAGE}/sudoers"
printf '%s\n' "ubuntu ALL=(root) NOPASSWD: /usr/bin/systemctl restart ${SERVICE}" \
  | sudo tee "${sudoers_tmp}" >/dev/null
# Validate BEFORE it lands in sudoers.d: a file with a syntax error there is
# ignored with a warning on every sudo, or worse, and would sit until noticed.
sudo visudo -c -q -f "${sudoers_tmp}"
if sudo test -f "${SUDOERS}" && sudo cmp -s "${sudoers_tmp}" "${SUDOERS}"; then
  echo "    ${SUDOERS} unchanged"
else
  if sudo test -e "${SUDOERS}"; then
    echo "    ${SUDOERS} differs from the expected rule:"
    # diff exits 1 for "different", which is expected here; 2 is an error.
    { sudo diff -u "${SUDOERS}" "${sudoers_tmp}" || [ $? -eq 1 ]; } | sed 's/^/      /'
    # Outside sudoers.d: sudo reads every file in there whose name has no dot
    # or ~, and a backup must never be live.
    backup="/root/communication-deploy.bak.$(date -u +%Y%m%dT%H%M%SZ)"
    sudo install -m 440 -o root -g root "${SUDOERS}" "${backup}"
    echo "    previous rule saved to ${backup}"
  fi
  sudo install -m 440 -o root -g root "${sudoers_tmp}" "${SUDOERS}"
  echo "    ${SUDOERS} installed"
fi
sudo visudo -c -q

echo "==> environment file"
# Right before the units that read it: a failure in between would otherwise
# leave /etc/communication/env in place while the old units still read the
# old file.
# The app's settings live in /etc/communication/env, root:ubuntu 0640, in a
# directory only root can write. systemd reads every EnvironmentFile as root,
# before it drops to User=ubuntu: under /srv (ubuntu's) the file could be
# swapped for a link to any root-only KEY=value file -- the off-box backup
# credentials -- and read back from the process environment. ubuntu still
# reads this one (remote-deploy.sh sources it for the migration); it cannot
# change what systemd reads. Edited with `sudoedit`.
APP_USER=ubuntu
ETC_DIR=/etc/communication
ENV_FILE="${ETC_DIR}/env"
OLD_ENV="${SHARED}/env"
# as_app <cmd...>: runs it as ${APP_USER}, never as root. Reading the old file
# with ubuntu's own rights means a link planted there reaches nothing ubuntu
# could not already read -- the copy below cannot become the exploit it fixes.
as_app() {
  if [ "$(id -un)" = "${APP_USER}" ]; then "$@"; else sudo -u "${APP_USER}" -- "$@"; fi
}
env_template() {
  cat <<'ENVEOF'
# Read by communication-web, -scheduler and -metrics (systemd
# EnvironmentFile), and sourced by remote-deploy.sh for the migration.
# root:ubuntu 0640 in a root-owned directory: ubuntu reads it, cannot
# replace it. Edit with `sudoedit /etc/communication/env`.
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
}
sudo install -d -m 755 -o root -g root "${ETC_DIR}"
if sudo test -L "${ENV_FILE}" || { sudo test -e "${ENV_FILE}" && ! sudo test -f "${ENV_FILE}"; }; then
  echo "refusing: ${ENV_FILE} exists and is not a regular file -- inspect it" >&2
  exit 1
fi
if sudo test -f "${ENV_FILE}"; then
  echo "    ${ENV_FILE} exists, left alone"
elif [ -e "${OLD_ENV}" ] || [ -L "${OLD_ENV}" ]; then
  # First run since the move: copy the live file over, byte for byte. Only a
  # plain file of ubuntu's, with one name (stat does not follow links): a
  # link, a hard link or anything else is refused, and nothing is installed.
  kind="$(stat -c '%F:%U:%h' -- "${OLD_ENV}")"
  case "${kind}" in
    "regular file:${APP_USER}:1"|"regular empty file:${APP_USER}:1") ;;
    *) echo "refusing to migrate ${OLD_ENV}: ${kind} (expected a regular file owned by ${APP_USER}, one link)." >&2
       echo "No unit installed. Inspect it (ls -la ${SHARED}), restore a plain file, re-run." >&2
       exit 1 ;;
  esac
  as_app cat -- "${OLD_ENV}" | sudo tee "${STAGE}/env" >/dev/null
  sudo install -m 640 -o root -g "${APP_USER}" "${STAGE}/env" "${ENV_FILE}"
  as_app cat -- "${OLD_ENV}" | sudo cmp -s - "${ENV_FILE}" \
    || { echo "${OLD_ENV} changed while it was copied -- re-run" >&2; sudo rm -f -- "${ENV_FILE}"; exit 1; }
  echo "    copied ${OLD_ENV} -> ${ENV_FILE}"
else
  env_template | sudo tee "${STAGE}/env" >/dev/null
  sudo install -m 640 -o root -g "${APP_USER}" "${STAGE}/env" "${ENV_FILE}"
  echo "    created ${ENV_FILE} -- FILL IN THE CHANGE_ME VALUES (sudoedit ${ENV_FILE})"
fi
# Re-asserted on every run, whoever touched it since.
sudo chown root:"${APP_USER}" "${ENV_FILE}"
sudo chmod 640 "${ENV_FILE}"

echo "==> systemd units"
for name in communication-web.service \
            communication-scheduler.service communication-scheduler.timer \
            communication-metrics.service communication-metrics.timer; do
  install_unit "${name}"
done
sudo systemctl daemon-reload
# Enabled, not started: before the first release there is nothing to run.
sudo systemctl enable "${SERVICE}"
# The timers only fire once the web service is up; enabling them before the
# first release exists is harmless (the unit fails, the next tick retries).
sudo systemctl enable --now communication-scheduler.timer communication-metrics.timer
# enable --now leaves a running timer on its old schedule: restart a changed
# one. A changed .service of a timer needs nothing more -- the next tick runs
# the reloaded unit (restarting it would fire a run now).
for name in communication-scheduler.timer communication-metrics.timer; do
  if unit_changed "${name}"; then
    sudo systemctl restart "${name}"
    echo "    restarted ${name}"
  fi
done
# The web service runs on its old unit until restarted; do it only if the
# unit changed and the service is running (a stopped one is started by the
# next deploy).
if unit_changed "${SERVICE}.service"; then
  if sudo systemctl is-active --quiet "${SERVICE}"; then
    sudo systemctl restart "${SERVICE}"
    echo "    restarted ${SERVICE} (unit changed)"
  else
    echo "    ${SERVICE} not running -- new unit used on its next start"
  fi
fi

# Every unit now reads ${ENV_FILE}, and the running web service was restarted
# onto it above (the timers' next tick reads it). The old file is set aside,
# not deleted -- it is the rollback -- under a name nothing reads, and stays
# ubuntu's: it holds nothing ubuntu cannot read in ${ENV_FILE} anyway.
if [ -L "${OLD_ENV}" ]; then
  echo "    WARNING: ${OLD_ENV} is a symbolic link. Nothing reads it any more; remove it: rm ${OLD_ENV}"
elif [ -f "${OLD_ENV}" ]; then
  if ! as_app cat -- "${OLD_ENV}" | sudo cmp -s - "${ENV_FILE}"; then
    echo "    NOTE: ${OLD_ENV} differs from ${ENV_FILE}, which is the one in use."
    echo "    Compare before deleting the old one: diff ${OLD_ENV}.migrated-* ${ENV_FILE}"
  fi
  retired="${OLD_ENV}.migrated-$(date -u +%Y%m%dT%H%M%SZ)"
  as_app mv -- "${OLD_ENV}" "${retired}"
  as_app chmod 600 -- "${retired}"
  echo "    ${OLD_ENV} retired as ${retired} -- nothing reads it; delete it once the app is checked"
fi

echo "==> nightly backup"
# Installed here and ONLY here, like every unit: anything the deploy user
# could stage for root to install would make that user root. A change to the
# unit, the timer or backup.sh lands when this script is re-run by hand.
#
# Nothing below lives where ubuntu (the app and deploy user) can write:
#   comm-backup                   system user the backup runs as; no login,
#                                 no home, no groups in /etc/group -- the unit
#                                 grants it `ubuntu` (to read the live data)
#                                 and `skalable-backup` for its run only
#   /var/backups/communication    the archives -- comm-backup 0700, files 0600
#   /etc/communication/backup-env       this app's settings -- root 0600
#   /etc/skalable/                      shared by every Skalable app's backup
#                                       -- root:root 0755
#   /etc/skalable/backup-remote.env     shared off-box settings -- root 0600
#   /etc/skalable/backup-remote/        off-box tool config and keys --
#       root:skalable-backup 0750, files 0640: the backup reads, cannot change
# The two env files are read by systemd itself (EnvironmentFile) as root,
# before it drops privileges, so they need no group. The client-manager
# backup uses the same /etc/skalable files and the same group.
sudo groupadd --system -f skalable-backup
if ! id comm-backup >/dev/null 2>&1; then
  sudo useradd --system --user-group --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin --comment "Communication nightly backup" comm-backup
fi
echo "    user comm-backup, group skalable-backup"

sudo install -d -m 700 -o comm-backup -g comm-backup /var/backups/communication
sudo install -d -m 755 -o root -g root /etc/communication /etc/skalable
sudo install -d -m 750 -o root -g skalable-backup /etc/skalable/backup-remote
# find does not follow symlinks (-P), and -type d / -type f never match one:
# a link planted in there is neither chowned nor chmodded through.
sudo find /etc/skalable/backup-remote -mindepth 1 -type d \
  -exec chown root:skalable-backup {} + -exec chmod 750 {} +
sudo find /etc/skalable/backup-remote -mindepth 1 -type f \
  -exec chown root:skalable-backup {} + -exec chmod 640 {} +
echo "    /var/backups/communication (comm-backup 0700), /etc/skalable/backup-remote (root:skalable-backup 0750)"

# Never overwritten: these are edited by hand once created. Either may also
# have been written by the client-manager provision first (the shared one).
REMOTE_ENV=/etc/skalable/backup-remote.env
if sudo test -f "${REMOTE_ENV}"; then
  echo "    ${REMOTE_ENV} exists, left alone"
else
  sudo tee "${REMOTE_ENV}" >/dev/null <<'REMOTEEOF'
# Off-box copy of the nightly backups, shared by every Skalable app on this
# box (communication-backup, client-manager-backup). Each app then reads its
# own /etc/<app>/backup-env, which overrides anything here.
# Read by systemd (EnvironmentFile): one KEY=value per line, no quotes, no $.
# Not in git. See the DEPLOYMENT.md backup section of either repository.
#
# Only the off-box keys below belong here. BACKUP_KEEP, BACKUP_DIR and
# BACKUP_REMOTE_SUBDIR are per app: set them in /etc/<app>/backup-env only.
#
# EMPTY BACKUP_REMOTE = no off-box copy, and no error.
# Setting it REQUIRES BACKUP_AGE_RECIPIENT (an age public key, age1...): every
# copy is encrypted to it, and refused without it. Keep the private key OFF
# this server.
# Each app writes into its own folder under it: <BACKUP_REMOTE>/communication/,
# <BACKUP_REMOTE>/client-manager/.
# The credentials below can write AND delete in every app's folder: prefer a
# destination that keeps deleted or overwritten files (bucket versioning or
# object lock, rrsync -wo -no-del), or one key per app in /etc/<app>/backup-env.
#
# rclone: BACKUP_REMOTE=<remote>:<path>, e.g. b2:my-bucket/skalable
# rsync:  BACKUP_REMOTE=user@host:/path/skalable, BACKUP_TOOL=rsync, and
#         BACKUP_SSH=ssh -i /etc/skalable/backup-remote/id_ed25519 -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/skalable/backup-remote/known_hosts
BACKUP_REMOTE=
BACKUP_AGE_RECIPIENT=
BACKUP_TOOL=rclone
RCLONE_CONFIG=/etc/skalable/backup-remote/rclone.conf
REMOTEEOF
  echo "    wrote ${REMOTE_ENV} (no off-box copy configured)"
fi

APP_ENV=/etc/communication/backup-env
if sudo test -f "${APP_ENV}"; then
  echo "    ${APP_ENV} exists, left alone"
else
  sudo tee "${APP_ENV}" >/dev/null <<'APPEOF'
# Read by communication-backup.service (systemd EnvironmentFile), AFTER
# /etc/skalable/backup-remote.env: anything set here wins over it.
# One KEY=value per line, no quotes, no $. Not in git; every value is
# optional. See DEPLOYMENT.md section 6.
#
# Archives kept on this server, newest first.
BACKUP_KEEP=14
#
# This app's folder under BACKUP_REMOTE (one plain name).
#BACKUP_REMOTE_SUBDIR=communication
#
# To send this app somewhere else than the shared destination, set
# BACKUP_REMOTE (and BACKUP_AGE_RECIPIENT, BACKUP_TOOL...) here.
APPEOF
  echo "    wrote ${APP_ENV}"
fi
# Read last, a line here that sets an off-box key to nothing silently
# overrides the shared file for this app (no copy, or no encryption key).
masking="$(sudo grep -E '^(BACKUP_REMOTE|BACKUP_AGE_RECIPIENT|BACKUP_TOOL|RCLONE_CONFIG|BACKUP_SSH)=[[:space:]"]*$' "${APP_ENV}" \
  | grep -v '^[[:space:]]*#' | cut -d= -f1 | sort -u | tr '\n' ' ' || true)"
if [ -n "${masking}" ]; then
  echo "    WARNING: ${APP_ENV} sets ${masking}to nothing:"
  echo "    it overrides ${REMOTE_ENV} for this app. Delete those lines unless intended."
fi
# Re-asserted on every run, whoever touched them since.
sudo chown root:root "${REMOTE_ENV}" "${APP_ENV}"
sudo chmod 600 "${REMOTE_ENV}" "${APP_ENV}"

sudo install -m 755 -o root -g root "${STAGE}/backup.sh" /usr/local/sbin/communication-backup
install_unit communication-backup.service
install_unit communication-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now communication-backup.timer
# Restarted when changed, so a new schedule takes effect on a re-run.
if unit_changed communication-backup.timer; then
  sudo systemctl restart communication-backup.timer
  echo "    restarted communication-backup.timer"
fi
echo "    backup timer enabled -- next run: $(sudo systemctl show -p NextElapseUSecRealtime --value communication-backup.timer)"

echo "==> LinkedIn token check"
# Daily; mails when an account has expired or expires within 7 days
# (DEPLOYMENT.md section 7). Two units, two users: the check reads app.db as
# comm-check -- a system user for this alone, owning nothing, given the
# ubuntu group by its unit only -- and never sees the SMTP password; the mail
# is sent by communication-linkedin-alert.service as the CRM's skalable-alert
# user, which never opens app.db. Not comm-backup: that user owns the
# archives, and a process of the same user could rewrite them or trace the
# backup while it runs.
if ! id comm-check >/dev/null 2>&1; then
  sudo useradd --system --user-group --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin --comment "Communication LinkedIn token check" comm-check
fi
echo "    user comm-check"
sudo install -m 755 -o root -g root "${STAGE}/linkedin-check.sh" /usr/local/sbin/communication-linkedin-check
install_unit communication-linkedin-check.service
install_unit communication-linkedin-check.timer
install_unit communication-linkedin-alert.service
sudo systemctl daemon-reload
sudo systemctl enable --now communication-linkedin-check.timer
if unit_changed communication-linkedin-check.timer; then
  sudo systemctl restart communication-linkedin-check.timer
  echo "    restarted communication-linkedin-check.timer"
fi
echo "    LinkedIn check enabled -- next run: $(sudo systemctl show -p NextElapseUSecRealtime --value communication-linkedin-check.timer)"
# The mail side (the skalable-alert user and script, /etc/skalable/alerts.env,
# skalable-alert@.service for the backup's OnFailure=) comes from the CRM's
# provision.sh. Without it the checks still run; their failures are in the
# journal only.
if ! id skalable-alert >/dev/null 2>&1 || [ ! -x /usr/local/sbin/skalable-alert ] \
   || ! sudo test -f /etc/systemd/system/skalable-alert@.service; then
  echo "    WARNING: the shared alert mails are not installed (skalable-alert user,"
  echo "    /usr/local/sbin/skalable-alert, skalable-alert@.service): run the CRM's"
  echo "    deploy/provision.sh (client_manager, DEPLOYMENT.md section 11). Until then"
  echo "    a failed backup or LinkedIn check is only logged, not mailed."
fi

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
  sudo cat "${STAGE}/nginx-communication.conf" | sed "s/comm\.skalable\.fr/${DOMAIN}/g" \
    | sudo tee /etc/nginx/sites-available/communication >/dev/null
  sudo ln -sfn /etc/nginx/sites-available/communication /etc/nginx/sites-enabled/
  sudo nginx -t && sudo systemctl reload nginx
  echo "    installed and reloaded"
fi

echo
echo "done. next: fill in ${ENV_FILE} (sudoedit ${ENV_FILE}), then push to main."
