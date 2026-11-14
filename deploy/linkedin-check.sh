#!/usr/bin/env bash
# Daily check of the LinkedIn accounts' tokens: are any expired, or about to?
# A LinkedIn token lasts about 60 days and nothing renews it but a
# reconnection from the Accounts page; once expired, scheduled posts and
# metrics to that account fail.
#
# Installed by deploy/provision.sh as /usr/local/sbin/communication-linkedin-check.
# Nothing else installs or updates it. See DEPLOYMENT.md section 7. Two modes,
# run by two units as two different users, so that the user that reads the
# database never holds the SMTP password, and the one that holds it never
# reads the database:
#
#   communication-linkedin-check            the check. Run by
#     communication-linkedin-check.service as `comm-check`, which reads
#     app.db through the ubuntu group, with no network and no access to
#     /etc/skalable. Prints counts and dates (never an id, a name or a
#     token) and exits:
#       0  nothing to do
#       3  at least one account expires within LINKEDIN_CHECK_DAYS
#       4  at least one account has expired
#       1  the check itself failed (database missing, unreadable date...)
#     Any non-zero status fails the unit, whose OnFailure= starts:
#
#   communication-linkedin-check --alert    the mail. Run by
#     communication-linkedin-alert.service as `skalable-alert` (the CRM's
#     shared alert user, /etc/skalable/alerts.env), which cannot read the
#     database. It reads the check's exit status with `systemctl show` and
#     mails a fixed text for it through /usr/local/sbin/skalable-alert. The
#     counts stay in the check's journal.
#
# Settings (environment), for tests:
#   LINKEDIN_CHECK_DB    the database  (/srv/communication/shared/data/app.db)
#   LINKEDIN_CHECK_DAYS  warning delay (7)
set -euo pipefail
cd /
export LC_ALL=C.UTF-8

DB="${LINKEDIN_CHECK_DB:-/srv/communication/shared/data/app.db}"
DAYS="${LINKEDIN_CHECK_DAYS:-7}"
CHECK_UNIT=communication-linkedin-check.service
ACCOUNTS_URL=https://comm.skalable.fr/accounts
EXIT_SOON=3
EXIT_EXPIRED=4

fail() { printf 'linkedin check failed: %s\n' "$*" >&2; exit 1; }
when() { date -d "@$1" '+%Y-%m-%d %H:%M %Z'; }

# --- the mail ------------------------------------------------------------------
if [ "${1:-}" = --alert ]; then
  [ $# -eq 1 ] || fail "usage: communication-linkedin-check [--alert]"
  status="$(systemctl show -p ExecMainStatus --value -- "${CHECK_UNIT}" 2>/dev/null || true)"
  case "${status}" in
    "${EXIT_EXPIRED}")
      subject="LinkedIn : reconnexion nécessaire"
      body="Au moins un compte LinkedIn de l'outil Communication a expiré : ses publications programmées et ses statistiques échouent jusqu'à ce qu'il soit reconnecté."
      ;;
    "${EXIT_SOON}")
      subject="LinkedIn : reconnexion nécessaire"
      body="Au moins un compte LinkedIn de l'outil Communication expire dans moins de ${DAYS} jours. Le reconnecter avant évite que des publications programmées échouent."
      ;;
    *)
      subject="LinkedIn : la vérification a échoué"
      body="La vérification quotidienne des comptes LinkedIn n'a pas pu se faire (code ${status:-inconnu}). Elle sera retentée demain."
      ;;
  esac
  {
    printf '%s\n\n' "${body}"
    if [ "${status}" = "${EXIT_EXPIRED}" ] || [ "${status}" = "${EXIT_SOON}" ]; then
      printf 'Se reconnecter : %s (bouton « Connect with LinkedIn », avec le même compte LinkedIn).\n\n' "${ACCOUNTS_URL}"
    fi
    printf 'Détail (nombres et dates) sur le serveur :\n'
    printf '  journalctl -u %s -n 20 --no-pager\n' "${CHECK_UNIT}"
    printf '\nCe message revient chaque jour tant que la situation dure.\n'
  } | /usr/local/sbin/skalable-alert "${subject}"
  exit
fi

# --- the check -------------------------------------------------------------------
[ $# -eq 0 ] || fail "usage: communication-linkedin-check [--alert]"
[[ "${DAYS}" =~ ^[0-9]{1,4}$ ]] || fail "LINKEDIN_CHECK_DAYS must be a number of days"
[ -f "${DB}" ] || fail "database ${DB} not found"
[ -r "${DB}" ] || fail "database ${DB} is not readable by $(id -un)"
command -v sqlite3 >/dev/null || fail "sqlite3 is not installed"

now="$(date +%s)"
limit=$(( now + DAYS * 86400 ))
# Prisma stores DateTime as ISO text with this adapter (better-sqlite3), e.g.
# 2026-01-01T00:00:00.000+00:00; integer milliseconds are read too. A date
# neither can read is counted and fails the check rather than pass silently.
# Only aggregates come out: counts and two epoch seconds.
sql="WITH li AS (
  SELECT CASE typeof(expiresAt)
           WHEN 'integer' THEN expiresAt / 1000
           WHEN 'real'    THEN CAST(expiresAt / 1000 AS INTEGER)
           WHEN 'text'    THEN CAST(strftime('%s', expiresAt) AS INTEGER)
         END AS t
  FROM Account WHERE network = 'LINKEDIN' AND expiresAt IS NOT NULL
)
SELECT COUNT(*) - COUNT(t),
       COALESCE(SUM(t < ${now}), 0),
       COALESCE(MIN(CASE WHEN t < ${now} THEN t END), ''),
       COALESCE(SUM(t >= ${now} AND t < ${limit}), 0),
       COALESCE(MIN(CASE WHEN t >= ${now} AND t < ${limit} THEN t END), '')
FROM li;"
# The database is ubuntu's to write, so treat it as hostile: -safe (no
# ATTACH, no extension, no file I/O from SQL), the schema's own functions
# not trusted, read-only. .timeout: wait for a write in progress.
row="$(sqlite3 -safe -bail -readonly -batch -noheader -list -separator '|' "${DB}" \
         ".timeout 60000" "PRAGMA trusted_schema = OFF;" "${sql}")" \
  || fail "query on ${DB} failed (see above)"
IFS='|' read -r unreadable expired first_expired soon first_soon <<< "${row}"
for v in "${unreadable}" "${expired}" "${soon}"; do
  [[ "${v}" =~ ^[0-9]+$ ]] || fail "unexpected answer from the database"
done
for v in "${first_expired}" "${first_soon}"; do
  [[ "${v}" =~ ^-?[0-9]*$ ]] || fail "unexpected answer from the database"
done

msg="LinkedIn: ${expired} expired"
[ "${expired}" -eq 0 ] || msg+=" (earliest $(when "${first_expired}"))"
msg+=", ${soon} expiring within ${DAYS} days"
[ "${soon}" -eq 0 ] || msg+=" (first $(when "${first_soon}"))"
echo "${msg}"
[ "${unreadable}" -eq 0 ] || fail "${unreadable} LinkedIn expiry date(s) in a format this check cannot read"

if [ "${expired}" -gt 0 ]; then exit "${EXIT_EXPIRED}"; fi
if [ "${soon}" -gt 0 ]; then exit "${EXIT_SOON}"; fi
echo "nothing to do"
