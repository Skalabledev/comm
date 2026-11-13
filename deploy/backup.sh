#!/usr/bin/env bash
# Nightly backup of the Communication app: its SQLite database and its uploads.
#
# Installed by deploy/provision.sh as /usr/local/sbin/communication-backup
# and run by communication-backup.service (fired by
# communication-backup.timer) as the `comm-backup` system user. Nothing else
# installs or updates it -- not the deploy, not the CI: a change here lands
# only when provision.sh is re-run by hand. See DEPLOYMENT.md section 6.
#
# What one run does, in order:
#   1. snapshots app.db with VACUUM INTO, read-only and safe against the app
#      writing at the same time (a plain cp of a live SQLite file can capture
#      a torn write)
#   2. checks the snapshot with PRAGMA integrity_check -- anything but "ok"
#      fails the run, so a damaged database is never kept as a good backup
#   3. checks there is room (about twice the last archive, plus a margin),
#      then tars and gzips that snapshot together with the uploads directory
#      into ONE archive, communication-<UTC stamp>.tar.gz, written as a hidden
#      .partial file
#   4. checks the archive: gzip stream intact, and the app.db inside it is
#      byte for byte the snapshot that passed step 2
#   5. fsyncs it and renames it into place (atomic within one directory)
#   6. deletes all but the newest BACKUP_KEEP archives -- never the new one
#   7. if BACKUP_REMOTE is set, encrypts the new archive with age for
#      BACKUP_AGE_RECIPIENT and copies the encrypted file to
#      <BACKUP_REMOTE>/<BACKUP_REMOTE_SUBDIR>/. Without a recipient it refuses:
#      a backup never leaves the box in clear.
#
# Any failure exits non-zero, so the unit shows as failed in
# `systemctl status` and the reason is in the journal. A failed or refused
# off-box copy still leaves the local archive in place.
#
# Settings (environment). The unit reads, in this order, each one optional:
#   /etc/skalable/backup-remote.env   off-box settings shared by every
#                                     Skalable app on this box
#   /etc/communication/backup-env     this app's own; overrides the above
#   BACKUP_DIR            where archives go        (/var/backups/communication)
#   BACKUP_KEEP           how many to keep         (14 -- two weeks of nights)
#   BACKUP_DB             the live database        (/srv/communication/shared/data/app.db)
#   BACKUP_UPLOADS        the live uploads         (/srv/communication/shared/uploads)
#   BACKUP_REMOTE         off-box destination      (empty: no copy, and no error)
#   BACKUP_REMOTE_SUBDIR  this app's folder in it  (communication)
#   BACKUP_AGE_RECIPIENT  age public key           (required with BACKUP_REMOTE)
#   BACKUP_TOOL           rclone | rsync           (rclone)
#   BACKUP_SSH            rsync's -e command       (ssh -o BatchMode=yes)
#   RCLONE_CONFIG         read by rclone itself, if BACKUP_TOOL=rclone
set -euo pipefail
# Every path below is absolute; start from a directory nobody else controls.
cd /

BACKUP_DIR="${BACKUP_DIR:-/var/backups/communication}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
BACKUP_DB="${BACKUP_DB:-/srv/communication/shared/data/app.db}"
BACKUP_UPLOADS="${BACKUP_UPLOADS:-/srv/communication/shared/uploads}"
BACKUP_REMOTE="${BACKUP_REMOTE:-}"
BACKUP_REMOTE_SUBDIR="${BACKUP_REMOTE_SUBDIR:-communication}"
BACKUP_AGE_RECIPIENT="${BACKUP_AGE_RECIPIENT:-}"
BACKUP_TOOL="${BACKUP_TOOL:-rclone}"
BACKUP_SSH="${BACKUP_SSH:-ssh -o BatchMode=yes}"

PREFIX=communication

log()  { printf '%s\n' "$*"; }
fail() { printf 'backup failed: %s\n' "$*" >&2; exit 1; }

case "${BACKUP_KEEP}" in
  ''|*[!0-9]*) fail "BACKUP_KEEP must be a positive integer, got '${BACKUP_KEEP}'" ;;
esac
# Base 10, so a leading zero (08) is not read as a bad octal number below.
BACKUP_KEEP=$((10#${BACKUP_KEEP}))
[ "${BACKUP_KEEP}" -ge 1 ] || fail "BACKUP_KEEP must be at least 1"

# Nothing outside the owner reads an archive: it holds the whole database,
# LinkedIn tokens included. The unit sets UMask=0077 too; this covers a run
# by hand.
umask 077

[ -d "${BACKUP_DIR}" ] || fail "${BACKUP_DIR} does not exist (run deploy/provision.sh)"
[ -w "${BACKUP_DIR}" ] || fail "${BACKUP_DIR} is not writable by $(id -un)"
# Checked here, not left to sqlite3: opening a missing file would otherwise
# be a confusing "unable to open database" at best.
[ -f "${BACKUP_DB}" ] || fail "database ${BACKUP_DB} not found"
[ -r "${BACKUP_DB}" ] || fail "database ${BACKUP_DB} is not readable by $(id -un)"
# The real directory, not a symlink: tar -C would follow one wherever it
# points.
if [ ! -d "${BACKUP_UPLOADS}" ] || [ -L "${BACKUP_UPLOADS}" ]; then
  fail "uploads ${BACKUP_UPLOADS} is not a directory"
fi
command -v sqlite3 >/dev/null || fail "sqlite3 is not installed"

tmp=""
work=""
outgoing=""
cleanup() {
  if [ -n "${tmp}" ]; then rm -f -- "${tmp}"; fi
  if [ -n "${work}" ]; then rm -rf -- "${work}"; fi
  if [ -n "${outgoing}" ]; then rm -rf -- "${outgoing}"; fi
}
trap cleanup EXIT
# `systemctl stop` sends SIGTERM; turn it into an exit so the trap above
# still removes the half-written files.
trap 'exit 143' TERM
trap 'exit 130' INT

# A run killed outright (SIGKILL, power loss) cannot clean up after itself.
# Anything a day old is certainly not a run in progress.
find "${BACKUP_DIR}" -maxdepth 1 \
  \( -name ".${PREFIX}-*.partial" -o -name '.work.*' -o -name '.outgoing.*' \) \
  -mmin +1440 -exec rm -rf -- {} +

# UTC so names sort chronologically across DST changes; the rotation below
# relies on lexical order being age order. One name per second: a second run
# within the same second (two `systemctl start` in a row) waits for the next
# second rather than collide. The name is claimed by creating its .partial
# file with noclobber, which is atomic, and only kept if no finished archive
# already has it.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  name="${PREFIX}-${stamp}.tar.gz"
  final="${BACKUP_DIR}/${name}"
  candidate="${BACKUP_DIR}/.${name}.partial"
  if ( set -o noclobber; : > "${candidate}" ) 2>/dev/null; then
    tmp="${candidate}"
    [ -e "${final}" ] || break
    rm -f -- "${tmp}"
    tmp=""
  fi
  sleep 1
done
[ -n "${tmp}" ] || fail "could not claim an archive name in ${BACKUP_DIR} after 10 tries"

# --- 1-2. database snapshot -------------------------------------------------
work="$(mktemp -d "${BACKUP_DIR}/.work.XXXXXX")"
snapshot="${work}/app.db"

log "snapshotting ${BACKUP_DB}"
# -readonly: this never writes to the live database, whatever happens.
# .timeout: wait up to 60 s for the app to finish a write instead of failing
# on the first SQLITE_BUSY. VACUUM INTO reads inside a single transaction, so
# the copy is one consistent state of the database. The target path is built
# here from mktemp's output and contains no quote.
sqlite3 -bail -readonly "${BACKUP_DB}" \
  ".timeout 60000" \
  "VACUUM INTO '${snapshot}'" \
  || fail "VACUUM INTO failed on ${BACKUP_DB} (see above)"
[ -s "${snapshot}" ] || fail "snapshot of ${BACKUP_DB} is empty"

check="$(sqlite3 -bail -readonly "${snapshot}" "PRAGMA integrity_check")" \
  || fail "integrity_check could not run on the snapshot"
[ "${check}" = "ok" ] || fail "integrity_check on the snapshot did not return ok: ${check}"
log "snapshot passed integrity_check"

# --- 3-5. archive -----------------------------------------------------------
# Room for the archive and, later, its encrypted copy: about twice the last
# archive (or, on a first run, twice the snapshot plus the uploads), plus a
# margin so a backup never fills the disk the live database sits on.
margin_kb=$(( 64 * 1024 ))
last_archive=""
shopt -s nullglob
for f in "${BACKUP_DIR}/${PREFIX}-"[0-9]*T*Z.tar.gz; do last_archive="${f}"; done
shopt -u nullglob
# Each measure on its own line with its own failure message: inside $(( ))
# a failed command would only show up as an arithmetic error.
if [ -n "${last_archive}" ]; then
  base_bytes="$(stat -c %s -- "${last_archive}")" || fail "could not stat ${last_archive}"
  estimate_kb=$(( base_bytes / 1024 + 1 ))
else
  base_bytes="$(stat -c %s -- "${snapshot}")" || fail "could not stat the snapshot ${snapshot}"
  uploads_kb="$(du -sk -- "${BACKUP_UPLOADS}" | cut -f1)" \
    || fail "could not measure ${BACKUP_UPLOADS} (an unreadable upload? see above)"
  case "${uploads_kb}" in ''|*[!0-9]*) fail "could not measure ${BACKUP_UPLOADS}" ;; esac
  estimate_kb=$(( base_bytes / 1024 + uploads_kb + 1 ))
fi
need_kb=$(( 2 * estimate_kb + margin_kb ))
avail_kb="$(df -Pk -- "${BACKUP_DIR}" | awk 'NR == 2 { print $4 }')" \
  || fail "could not read the free space of ${BACKUP_DIR}"
case "${avail_kb}" in ''|*[!0-9]*) fail "could not read the free space of ${BACKUP_DIR}" ;; esac
[ "${avail_kb}" -ge "${need_kb}" ] \
  || fail "not enough free space in ${BACKUP_DIR}: ${avail_kb} KiB free, ${need_kb} KiB wanted (2 x ${estimate_kb} KiB + ${margin_kb} KiB margin)"

log "archiving the snapshot and ${BACKUP_UPLOADS} to ${final}"
# app.db at the archive root, the uploads under uploads/. Numeric owners: the
# names mean nothing on the machine that restores. An upload written while
# tar reads it makes tar exit 1 ("file changed as we read it"): the archive
# is still complete and readable, and that one file is retaken tomorrow, so
# it is a warning, not a failure. Anything else (2: fatal) fails the run.
# The transform renames only member names (S: symlink targets untouched).
uploads_parent="$(dirname -- "${BACKUP_UPLOADS}")"
uploads_name="$(basename -- "${BACKUP_UPLOADS}")"
rc=0
tar --create --gzip --file="${tmp}" --numeric-owner \
  --directory="${work}" app.db \
  --directory="${uploads_parent}" --transform="s,^${uploads_name},uploads,S" "${uploads_name}" \
  || rc=$?
case "${rc}" in
  0) ;;
  1) log "warning: an upload changed while it was archived (tar exit 1); archive kept" ;;
  *) fail "tar failed with exit ${rc} (see above; disk full?)" ;;
esac

gzip -t "${tmp}" || fail "gzip integrity check failed on ${tmp}"
# The database inside the archive must be exactly the one that passed
# integrity_check, not merely an entry with the right name.
tar --extract --gzip --file="${tmp}" --to-stdout app.db | cmp -s - "${snapshot}" \
  || fail "app.db in the archive differs from the checked snapshot"
uploads_in_archive="$(tar --list --gzip --file="${tmp}" | grep -c '^uploads/.' || true)"

sync -- "${tmp}"
mv -- "${tmp}" "${final}"
tmp=""
sync -- "${BACKUP_DIR}"
rm -rf -- "${work}"
work=""
log "wrote $(du -h -- "${final}" | cut -f1) to ${final} (app.db + ${uploads_in_archive} uploads entries)"

# --- 6. retention -------------------------------------------------------------
# Only names this script generates match (anything else in the directory is
# left alone), in lexical order, which the UTC timestamp makes chronological.
# The archive just written is excluded from the candidates and always kept,
# even if a clock that went backwards makes its name sort first.
shopt -s nullglob
older=()
for f in "${BACKUP_DIR}/${PREFIX}-"[0-9]*T*Z.tar.gz; do
  [ "${f}" = "${final}" ] || older+=("${f}")
done
shopt -u nullglob
excess=$(( ${#older[@]} - (BACKUP_KEEP - 1) ))
if [ "${excess}" -gt 0 ]; then
  for old in "${older[@]:0:${excess}}"; do
    rm -f -- "${old}"
    log "rotated out $(basename -- "${old}")"
  done
else
  excess=0
fi
log "keeping $(( ${#older[@]} - excess + 1 )) archive(s), limit ${BACKUP_KEEP}"

# --- 7. off-box copy ----------------------------------------------------------
# Off unless configured. Only the new archive is sent, never a sync of the
# directory: a wiped or corrupted local copy must not propagate. Retention at
# the destination is the destination's business.
if [ -z "${BACKUP_REMOTE}" ]; then
  log "BACKUP_REMOTE not set -- archive kept on this server only"
  exit 0
fi

# The archive holds the LinkedIn access tokens and every post, so it only
# ever leaves encrypted, to a key whose private half is not on this server.
[ -n "${BACKUP_AGE_RECIPIENT}" ] \
  || fail "BACKUP_REMOTE is set but BACKUP_AGE_RECIPIENT is not -- refusing to send an unencrypted backup (local archive kept: ${final})"
command -v age >/dev/null \
  || fail "age is not installed -- cannot encrypt for the off-box copy (sudo apt-get install age; local archive kept: ${final})"

outgoing="$(mktemp -d "${BACKUP_DIR}/.outgoing.XXXXXX")"
encrypted="${outgoing}/${name}.age"
age -r "${BACKUP_AGE_RECIPIENT}" -o "${encrypted}" -- "${final}" \
  || fail "age encryption failed (check BACKUP_AGE_RECIPIENT; local archive kept: ${final})"

# Each app has its own folder at the destination, so one remote shared by
# every app on the box never mixes their files (the names are prefixed too).
# One plain path segment: it must not be able to climb out of BACKUP_REMOTE
# or into another app's folder.
case "${BACKUP_REMOTE_SUBDIR}" in
  ''|.|..|*[!A-Za-z0-9._-]*) fail "BACKUP_REMOTE_SUBDIR must be one plain folder name, got '${BACKUP_REMOTE_SUBDIR}' (local archive kept: ${final})" ;;
esac
# A destination ending in ':' (rclone's "remote:", rsync's "host:") is the
# remote's own starting point; a '/' after it would make the path absolute,
# at the root of the remote host or bucket.
case "${BACKUP_REMOTE}" in
  *:) dest="${BACKUP_REMOTE}${BACKUP_REMOTE_SUBDIR}" ;;
  *)  dest="${BACKUP_REMOTE%/}/${BACKUP_REMOTE_SUBDIR}" ;;
esac
log "copying $(basename -- "${encrypted}") to ${dest}/ with ${BACKUP_TOOL}"
case "${BACKUP_TOOL}" in
  rclone)
    command -v rclone >/dev/null || fail "BACKUP_TOOL=rclone but rclone is not installed (local archive kept: ${final})"
    rclone copy --no-traverse -- "${encrypted}" "${dest}" \
      || fail "rclone copy to ${dest} failed (local archive kept: ${final})"
    ;;
  rsync)
    command -v rsync >/dev/null || fail "BACKUP_TOOL=rsync but rsync is not installed (local archive kept: ${final})"
    # rsync creates the last folder of the path (the app's) if missing, not
    # the ones above it: BACKUP_REMOTE itself must exist.
    rsync --times --chmod=F600 -e "${BACKUP_SSH}" -- "${encrypted}" "${dest}/" \
      || fail "rsync to ${dest} failed (local archive kept: ${final})"
    ;;
  *)
    fail "BACKUP_TOOL must be rclone or rsync, got '${BACKUP_TOOL}' (local archive kept: ${final})"
    ;;
esac
log "off-box copy done (encrypted for ${BACKUP_AGE_RECIPIENT})"
