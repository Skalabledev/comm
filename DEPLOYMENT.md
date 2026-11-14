# Deployment

`comm.skalable.fr` → nginx (TLS) → Next.js standalone server on
`127.0.0.1:3001` → SQLite at `/srv/communication/shared/data/app.db`.

Deploys run from `.github/workflows/deploy.yml` on every push to `main`. The
workflow builds on GitHub's runner, rsyncs a finished release to
`/srv/communication/releases/<sha>`, ships a minimal Prisma CLI tree, then
runs `deploy/remote-deploy.sh` on the box: snapshot the database, migrate,
swap the `current` symlink, restart, health-check `/login`, and roll back if
it never returns 200.

## 1. The server

`51.68.220.148` (Ubuntu, node 22). Everything binds to `127.0.0.1`; nginx is
the only thing listening on the outside.

| service | port | |
|---|---|---|
| `skalable-web` | 3000 | skalable.fr, the public site |
| `communication-web` | **3001** | this app |
| `communication-scheduler.timer` | -- | curls `/api/cron/publish-due` on :3001 once a minute |
| `communication-metrics.timer` | -- | curls `/api/cron/refresh-metrics` on :3001 once an hour |
| `communication-backup.timer` | -- | nightly archive of the database + uploads, section 6 |
| `saas-web` | 3002 | the portal |
| `client-manager-api` / `-web` | 3010 / 3011 | the CRM |

Nothing here touches the other three -- different port, different service,
different nginx file -- but run `nginx -t` before any reload, because a broken
config takes all of them down.

Layout under `/srv/communication`:

```
bin/remote-deploy.sh      installed by the workflow on every deploy
current -> releases/<sha>
releases/<sha>/           server.js, .next/, node_modules/, public/
migrator/                 prisma CLI + prisma/ + prisma.config.ts, for migrate deploy
shared/env.migrated-<UTC>  the settings before they moved to /etc (section 4);
                          read by nothing, delete once checked
shared/data/app.db        the database
shared/uploads/           user media; every release's public/uploads is a symlink here
shared/backups/           pre-<sha>.db snapshots, last ten kept (0600)
```

Outside `/srv`, out of the deploy user's reach (section 6):

```
/usr/local/sbin/communication-backup   deploy/backup.sh, installed by provision.sh
/var/backups/communication/            nightly archives (comm-backup, 0700)
/etc/communication/env                 the app's settings, systemd EnvironmentFile
                                       syntax (root:ubuntu 0640, section 4)
/etc/communication/backup-env          this app's backup settings (root, 0600)
/etc/skalable/backup-remote.env        off-box settings shared with the CRM (root, 0600)
/etc/skalable/backup-remote/           off-box credentials (root:skalable-backup, 0750)
```

## 2. One-time setup

### Repository secrets

The workflow needs four secrets, and **they are per-repository**: the same set
existed on the monorepo that first hosted this app, but GitHub secrets are
write-only, so they have to be set again here.

| Secret | Value |
|---|---|
| `VPS_HOST` | `51.68.220.148` |
| `VPS_USER` | `ubuntu` |
| `VPS_SSH_KEY` | the **private** deploy key (`~/.ssh/communication_deploy`) |
| `VPS_HOST_KEY` | the pinned `known_hosts` line for the VPS |

```bash
gh secret set VPS_HOST     --repo Skalabledev/comm --body "51.68.220.148"
gh secret set VPS_USER     --repo Skalabledev/comm --body "ubuntu"
gh secret set VPS_SSH_KEY  --repo Skalabledev/comm < ~/.ssh/communication_deploy
gh secret set VPS_HOST_KEY --repo Skalabledev/comm --body "51.68.220.148 ssh-ed25519 AAAA..."
```

The deploy key's public half is already in `~ubuntu/.ssh/authorized_keys` on
the box (the portal and the CRM deploy with the same one). If the private
half was lost with the laptop, make a new pair and pass `DEPLOY_PUBKEY` to
`provision.sh` below; the old one can stay, it is only a public key.

The host key is pinned rather than discovered with `ssh-keyscan`, which would
trust whatever answers on the day and defeat the point of checking. Get it
from a machine that already trusts the box: `grep 51.68.220.148 ~/.ssh/known_hosts`.

Until these are set the workflow fails at the "Configure SSH" step, after a
successful build -- so a red run there means missing secrets, not broken code.

### On the box

Already done for the live deployment; `provision.sh` is idempotent, so
re-running it is safe and is how a fresh box would be set up. It runs from a
**clean git checkout** on the box: it installs things as root (the sudoers
rule, the units, the backup script), so it refuses a tree with uncommitted
changes to tracked files, fetches `origin/main` and, if HEAD is not exactly
that commit, shows the difference and goes on only once you type the
commit's first 12 characters. Clean is not enough on its own: `ubuntu` owns
the checkout and can commit in it. It prints `origin`'s URL, any
`core.sshCommand` / `url.*` rewrite in the checkout's git config, and the
commit it installs from -- check them. The real check is `git ls-remote`
run from your own machine (below): `ubuntu` controls everything the box
itself can tell you.

Once the commit is settled, `provision.sh` never installs from the working
tree. It reads every file it installs as root (the seven units, `backup.sh`,
`nginx-communication.conf`) once, from that commit's git objects, into a
directory only root can read (`sudo mktemp -d`, removed on exit), and installs
from there. Each object is re-hashed and must match its id (the commit, the
trees down to `deploy/`, every file), so neither a file changed in the
working tree after the checks nor a tampered `.git/objects` gets installed.
This guards against stray or accidental changes on the box, **not** against a
compromised `ubuntu`: it owns `provision.sh` itself, the checkout and its
`PATH` (a fake `git` would pass these checks). Against that, only your own
`git ls-remote` comparison, from a healthy `ubuntu` account, counts. A file committed
as a symlink, or with an unexpected mode (`100644`; `100755` for
`backup.sh`), is refused.

The box clones with a **read-only key of its own**, not your forwarded agent
(`ssh -A` would let anything running as `ubuntu` use every key you hold for
as long as you are connected). Once:

```bash
ssh ubuntu@51.68.220.148
ssh-keygen -t ed25519 -N '' -C 'comm read-only checkout' -f ~/.ssh/comm_readonly
cat ~/.ssh/comm_readonly.pub
# GitHub > Skalabledev/comm > Settings > Deploy keys > Add: paste it,
# leave "Allow write access" UNCHECKED.
GIT_SSH_COMMAND='ssh -i ~/.ssh/comm_readonly -o IdentitiesOnly=yes' \
  git clone git@github.com:Skalabledev/comm.git ~/comm
git -C ~/comm config core.sshCommand 'ssh -i ~/.ssh/comm_readonly -o IdentitiesOnly=yes'
```

If `~/comm` is already there (this repository does not record how it was
first put on the box), keep it and point it at the read-only key instead of
cloning again:

```bash
git -C ~/comm remote -v                  # must be Skalabledev/comm on github.com
git -C ~/comm remote set-url origin git@github.com:Skalabledev/comm.git   # if not
git -C ~/comm config core.sshCommand 'ssh -i ~/.ssh/comm_readonly -o IdentitiesOnly=yes'
git -C ~/comm status                     # clean, on main
git -C ~/comm pull --ff-only
```

(Or clone over HTTPS with a fine-grained token limited to read access on
this one repository. If you must forward your agent after all, add the key
with `ssh-add -c` so every use asks you first.)

Then, each time:

```bash
cd ~/comm && git pull --ff-only
DOMAIN=comm.skalable.fr \
DEPLOY_PUBKEY="$(cat ~/.ssh/communication_deploy.pub)" \
  ./deploy/provision.sh
```

It creates the directory tree, writes `/etc/communication/env` with
`CHANGE_ME` placeholders (leaves an existing one alone, and moves the old
`shared/env` there on a box set up before: section 4), installs the deploy
key, a sudoers rule limited to what `remote-deploy.sh` runs (restart the web
service), every systemd unit, the nightly backup (section 6), and -- once the
certificate exists -- the nginx site.

`provision.sh` compares HEAD with `origin/main`, but `ubuntu` controls the
checkout's remote-tracking refs too. Before running it, compare with what
GitHub has, read from your own machine:

```bash
git -C ~/comm rev-parse HEAD                                         # on the server
git ls-remote git@github.com:Skalabledev/comm.git refs/heads/main    # on your machine: same sha
```

### Systemd units and sudo

**Deploys install no unit.** `provision.sh` installs all of them
(`communication-web.service`, `communication-scheduler.{service,timer}`,
`communication-metrics.{service,timer}`, `communication-backup.{service,timer}`,
`communication-linkedin-check.{service,timer}`, `communication-linkedin-alert.service`)
as root 0644 from the verified commit's git objects (above), reloads systemd, enables the timers,
restarts a timer whose unit changed, and restarts `communication-web` only if
its unit changed and it is running. Changing a unit is therefore a commit to
`main` **and then a re-run of `provision.sh`** by hand; a deploy alone leaves
the installed unit as it was. Each run prints which units it installed and
which were unchanged.

`remote-deploy.sh` does one privileged thing: `sudo -n systemctl restart
communication-web` (after the swap, and again on rollback). If that restart
fails (sudo refused, or systemctl failed), the deploy fails and points
`current` back at the previous release, so the next start runs verified code.
The sudoers rule `provision.sh` writes to
`/etc/sudoers.d/communication-deploy` is exactly that, nothing else:

```
ubuntu ALL=(root) NOPASSWD: /usr/bin/systemctl restart communication-web
```

No `status`: the deploy does not use it, and `systemctl status` runs a pager
(as root, under sudo) -- one question fewer. `saas-web` and `skalable-web`
still have a `status` rule of the same kind; it should go the same way in
their own repositories, later (not changed from here).

`provision.sh` validates it with `visudo -c` before installing it; if the
file on the box differs, it prints the diff, saves the old file to
`/root/communication-deploy.bak.<UTC stamp>` (root 0440, outside
`sudoers.d`, so it is never live), installs the new one 0440 and checks the
whole configuration again with `visudo -c`. A second run changes nothing.

Expected `sudo -l -U ubuntu` once this is provisioned (the other apps' rules
as checked on 13 Nov 2026; `Defaults` lines omitted):

```
User ubuntu may run the following commands on <host>:
    (ALL : ALL) ALL
    (root) NOPASSWD: /usr/bin/systemctl restart client-manager-api.service, /usr/bin/systemctl restart client-manager-web.service
    (root) NOPASSWD: /usr/bin/systemctl restart communication-web
    (root) NOPASSWD: /usr/bin/systemctl restart saas-web, /usr/bin/systemctl status saas-web
    (root) NOPASSWD: /usr/bin/systemctl restart skalable-web, /usr/bin/systemctl status skalable-web
```

The order and exact spelling of the other apps' lines follow their own
files in `/etc/sudoers.d`; what matters is that **nothing NOPASSWD names
`install`, `daemon-reload`, `enable` or a timer**. That is the whole
protection: what sudo allows. `/srv/communication/units/` is removed as
housekeeping (nothing reads it any more); its absence protects nothing by
itself. Check with:

```bash
sudo -l -U ubuntu                          # compare with the list above
sudo cat /etc/sudoers.d/communication-deploy
```

Also checked on the box, read-only, on 13 Nov 2026 (re-check after any change
to the box):

- `id ubuntu`: groups `ubuntu` and `sudo` only -- no `lxd`, `docker` or
  `disk`, any of which would be root by another door;
- systemd 259;
- `skalable-web` runs as `User=ubuntu`, like every app unit here;
- nothing in `/etc/systemd/system` is owned by `ubuntu` or world-writable, and
  no link there points into `/srv`.

```bash
id ubuntu
sudo find /etc/systemd/system \( -user ubuntu -o -perm -0002 \) ! -type l
sudo find /etc/systemd/system -type l -lname '/srv/*'
```

**What remains.** Before this change any shell as `ubuntu` (the app if
compromised, the CI deploy key) could stage a `User=root` unit in
`/srv/communication/units/`, install it with the password-free `install`
rule, `daemon-reload` and restart it: root without the password. That path
is closed once the new rule is in place. `ubuntu` is still the **admin
account**, `(ALL : ALL) ALL` with its password: a shell as `ubuntu` cannot use
it directly, but it can wait for the admin -- alias `sudo` in `~/.bashrc`,
put a fake `sudo` first on `PATH`, plant something in a checkout the admin
then runs with sudo (including `~/comm` before a `provision.sh` run; the
checks above do not stop a compromised `ubuntu`) -- and capture the password or the root shell. Treat a
compromise of `ubuntu` as serious still; the next step is a dedicated
`deploy` user, without a password sudo, for CI keys, separate from the admin.

**Root files `ubuntu` could read through systemd -- closed by the move to
`/etc`.** systemd reads every `EnvironmentFile` **as root**, before dropping
to `User=ubuntu`. While the app's was `shared/env`, in a directory `ubuntu`
controls, `ubuntu` (any shell as it, any CI key) could replace it with a link
to a root-only file in `KEY=value` or INI form, restart the service (or kill
it: `Restart=always`), and read the values in `/proc/<pid>/environ` --
`/etc/skalable/backup-remote.env`, `/etc/skalable/backup-remote/rclone.conf`
(the **off-box backup credentials**) and any other such file. The units now
read `/etc/communication/env`, root:ubuntu 0640 in a root-owned directory:
`ubuntu` reads it (its own app's settings, which it runs with anyway) but can
neither change nor replace it, so it no longer chooses what systemd reads.
Until `provision.sh` has been re-run on the box after this change (section
4, "Moving the settings to /etc"), the old units still read `shared/env` and
the hole is open. The portal's and the CRM's units get the same move in their
own repositories; until each is provisioned, the hole stays open through
them. Write-only or append-only credentials for the off-box destination (no
delete, no overwrite: bucket versioning or object lock, or `rrsync -wo
-no-del`) remain the right choice either way.

### Switching an existing box over

The new deploy needs a subset of the old rule (only `systemctl restart
communication-web`), so the order is:

1. **Merge to `main` first.** The deploy that follows no longer ships units
   or calls `install`/`daemon-reload`/`enable`; it works with the old rule
   still in place. (The other way round, an old deploy would fail on the
   missing `install` rule.)
2. **Then replace the rule**, with `provision.sh` (above, "each time") or by
   hand (below). Keep a **second SSH session open with `sudo -s`** during the
   change: if sudo breaks, that root shell is how you put the backup back.
3. **Then remove the old staging directory**, as housekeeping
   (`provision.sh` does it as well): `sudo rm -rf /srv/communication/units`.

By hand, the same as `provision.sh` does:

```bash
stamp=$(date -u +%Y%m%dT%H%M%SZ)
sudo cp -p /etc/sudoers.d/communication-deploy /root/communication-deploy.bak.$stamp
sudo visudo -c                                     # must be OK before touching anything
printf '%s\n' 'ubuntu ALL=(root) NOPASSWD: /usr/bin/systemctl restart communication-web' \
  | sudo tee /root/communication-deploy.new >/dev/null
sudo visudo -c -f /root/communication-deploy.new   # must say "parsed OK"
sudo install -m 440 -o root -g root /root/communication-deploy.new /etc/sudoers.d/communication-deploy
sudo visudo -c && sudo -n -l -U ubuntu             # OK, and the list above
sudo rm -f /root/communication-deploy.new
sudo rm -rf /srv/communication/units
```

Rollback, from the second session's root shell (`sudo -s`; no `sudo` needed
there, and it works even if sudo itself no longer does):

```bash
install -m 440 -o root -g root /root/communication-deploy.bak.<stamp> /etc/sudoers.d/communication-deploy && visudo -c
```

The backup restores the old rule, root path included: use it only to get
sudo working again, then fix forward.

## 3. TLS ordering

`nginx-communication.conf` references `/etc/letsencrypt/live/comm.skalable.fr/`,
so installing it before the certificate exists makes `nginx -t` fail, and a
failed reload takes **every site on the box down with it**. `provision.sh`
therefore skips the nginx step until the cert is there. Get the cert first,
with a temporary HTTP-only server block serving the ACME challenge from
`/var/www/certbot`:

```bash
sudo certbot certonly --webroot -w /var/www/certbot -d comm.skalable.fr \
  --non-interactive --agree-tos --keep-until-expiring

# only now, re-run provision.sh (or install the site by hand)
sudo nginx -t && sudo systemctl reload nginx
```

Renewal is webroot-based and needs `/.well-known/acme-challenge/` reachable
over plain HTTP; the `:80` block serves it before the redirect. Keep that
location ahead of the `return 301`, or renewal fails silently until the
certificate expires.

## 4. Configuration

`/etc/communication/env`, read as an `EnvironmentFile` by the web, scheduler
and metrics units. systemd's parser is simpler than dotenv's: one line per
value, no `export`, no shell interpolation, quotes stripped.
`remote-deploy.sh` also sources it with `set -a; .` before migrating, which is
why `AUTH_PASSWORD_HASH` uses `:` and never `$` as a separator.

`root:ubuntu 0640`, in `/etc/communication` (`root:root 0755`): `ubuntu` --
and so the deploy -- reads it, nobody but root writes it. `provision.sh`
re-imposes both on every run. Edit it with

```bash
sudoedit /etc/communication/env      # ubuntu's password; writes the file in place, owner and mode kept
```

never with `sudo nano`/`sudo vi` on a copy you then move in, and never as a
link: `provision.sh` refuses a link there.

| Variable | |
|---|---|
| `DATABASE_URL` | `file:/srv/communication/shared/data/app.db` -- absolute, outside the release. |
| `APP_BASE_URL` | `https://comm.skalable.fr`. The portal return URL is built on it. |
| `LINKEDIN_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI` | The LinkedIn app; the redirect must be `<APP_BASE_URL>/api/auth/linkedin/callback` and registered there. |
| `LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED` | `true` only once LinkedIn has approved that product. See README, "Connecting LinkedIn". |
| `AUTH_USERNAME` / `AUTH_PASSWORD_HASH` / `AUTH_SECRET` | This app's own login. Generate with `npx tsx scripts/auth-credentials.ts` on your machine and paste. |
| `PORTAL_AUTH_SECRET` | Must equal the portal's `AUTH_SECRET` byte for byte, or single sign-on stops with `?error=sso` on the login page. Empty turns SSO off. |
| `PORTAL_LOGIN_URL` | `https://saas.skalable.fr/login`. |
| `PORTAL_TOOL_ID` | `communication`, the id in the portal's `lib/tools.ts`. |
| `SCHEDULER_SECRET` | Bearer token both timers present to `/api/cron/publish-due` and `/api/cron/refresh-metrics`. Empty means the endpoints refuse everyone: scheduled posts wait for "Publish now", metrics for "Refresh now". |
| `BLUESKY_SERVICE_URL` | Reserved; not read by anything yet. |

After editing: `sudo systemctl restart communication-web`. No rebuild, no
deploy -- everything is read at request time. (The timer units read the
file afresh on every tick, so they need no restart.)

### Moving the settings to /etc (a box set up before)

Until this change, the file was `/srv/communication/shared/env`, `ubuntu`'s,
which let `ubuntu` point systemd at any root file (section 2, "Root files
`ubuntu` could read through systemd"). The move is done by `provision.sh`,
and the order matters:

1. **Merge to `main` first, let the deploy run.** The new `remote-deploy.sh`
   reads `/etc/communication/env` when it exists and the old `shared/env`
   otherwise (it says so: `note: /etc/communication/env missing, reading
   ...`), so it works on the box as it is.
2. **Then, on the box, pull and re-run `provision.sh`** (section 2, "On the
   box", the `git ls-remote` check included). Not while a deploy runs. **Do
   this before the CRM's and the portal's `provision.sh` move their settings
   to `/etc/client-manager/` and `/etc/saas/`**: those files are group
   `ubuntu`, and only this version of `communication-backup.service` hides
   them from `comm-backup`, which runs with that group (section 6, "What
   those two groups give"). On its first run since the change it:
   - refuses, before installing any unit, if `shared/env` is a link, a hard link
     or anything but a plain file owned by `ubuntu`;
   - copies it byte for byte into `/etc/communication/env` (read with
     `ubuntu`'s rights, written by root, `root:ubuntu 0640`) and checks the
     copy;
   - installs the web, scheduler and metrics units, now reading
     `/etc/communication/env`, reloads systemd and restarts
     `communication-web` if it runs (the timers' next tick reads the new
     file);
   - renames `shared/env` to `shared/env.migrated-<UTC>`, `ubuntu` 0600:
     nothing reads it any more, it is the rollback. It stays `ubuntu`'s and
     in `ubuntu`'s directory on purpose: it holds nothing `ubuntu` cannot read
     in `/etc/communication/env` anyway, and putting it back needs no root.
   Re-runs change nothing. A link later planted at `shared/env` is only
   reported: nothing reads that path.
3. **Check**, then delete the old copy:

```bash
cd ~/comm && git pull --ff-only && ./deploy/provision.sh
sudo stat -c '%U:%G %a %n' /etc/communication /etc/communication/env   # root:root 755, root:ubuntu 640
grep -h '^EnvironmentFile=' /etc/systemd/system/communication-{web,scheduler,metrics}.service   # all /etc/communication/env
systemctl is-active communication-web && curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/login   # active, 200
sudo systemctl start communication-scheduler.service && systemctl is-failed communication-scheduler.service   # "inactive": the bearer still works
ls -l /srv/communication/shared/env*          # only env.migrated-<UTC>
# once satisfied:
rm /srv/communication/shared/env.migrated-*
```

Rollback (before deleting the `.migrated-` copy): put the file back and
point the three units at it again, by hand. Not by re-running an older
`provision.sh`: that would also put back the older
`communication-backup.service`, which does not hide the CRM's and the
portal's settings from `comm-backup` (section 6).

```bash
mv /srv/communication/shared/env.migrated-<UTC> /srv/communication/shared/env
chmod 600 /srv/communication/shared/env
sudo sed -i 's|^EnvironmentFile=/etc/communication/env$|EnvironmentFile=/srv/communication/shared/env|' \
  /etc/systemd/system/communication-{web,scheduler,metrics}.service
sudo systemctl daemon-reload && sudo systemctl restart communication-web
sudo rm /etc/communication/env      # the new remote-deploy.sh would keep reading it, not the restored file
```

## 5. Operating it

```bash
sudo systemctl status communication-web
sudo journalctl -u communication-web -n 100 --no-pager -f

systemctl list-timers 'communication-*'               # next/last tick of each timer
sudo journalctl -u communication-scheduler -n 20      # each tick's curl; a failed
                                                      # unit means 401/503 -- check
                                                      # SCHEDULER_SECRET
sudo journalctl -u communication-metrics -n 5         # the hourly metrics pass
sudo journalctl -u communication-web | grep monitor   # what LinkedIn answered

ls -1dt /srv/communication/releases/*/        # newest first
ln -sfn /srv/communication/releases/<sha> /srv/communication/current   # manual rollback
sudo systemctl restart communication-web

sqlite3 /srv/communication/shared/data/app.db  # the database itself
ls -lt /srv/communication/shared/backups/      # pre-migration snapshots
```

`remote-deploy.sh` snapshots the database with `VACUUM INTO` before every
migration -- safe against a running writer, where a plain `cp` of a live
SQLite file can capture a torn write -- keeps the last ten, and makes them
0600. To restore one, follow the database steps of section 6 with the
snapshot in place of the extracted `app.db`. These are rollback points for a
bad migration, not backups: they live next to the data, under the deploy
user's control. The nightly archives in section 6 are the backups.

The unit runs with `ProtectSystem=strict`, so the process can write only to
`shared/` and `releases/` (the latter for `.next/cache`). Adding a new writable
location means adding a `ReadWritePaths=` line, or the app fails with EROFS.

## 6. Nightly backup

`communication-backup.timer` fires `communication-backup.service` every night
at **03:45** server time (plus up to 15 min of random delay; half an hour
after the CRM's 03:15 one). A missed night -- box down at that hour -- runs at
the next boot (`Persistent=true`). The work is `deploy/backup.sh`, installed
as `/usr/local/sbin/communication-backup`.

### What one run does

1. Snapshots `shared/data/app.db` with `VACUUM INTO`, opening it read-only.
   It is one consistent state of the database even with the app writing at
   the same time; a write in progress is waited for (up to 60 s).
2. Runs `PRAGMA integrity_check` on the snapshot. Anything but `ok` fails the
   run.
3. Writes **one archive** per run, `communication-<UTC stamp>.tar.gz`, holding
   `app.db` (the checked snapshot) at its root and `uploads/` (an empty
   directory is fine). One file, rather than a database/uploads pair, so a
   run is one unit everywhere: one name to rotate, encrypt, copy and restore,
   and a database never restored next to uploads from another night. It is
   preceded by a free-space check (about twice the last archive plus
   64 MiB, else the run fails with the numbers), written as a hidden
   `.partial`, checked (`gzip -t`, and the `app.db`
   inside compared byte for byte with the checked snapshot), fsynced, then
   renamed into place: a file named `communication-*.tar.gz` is always
   complete.
4. Deletes all but the newest `BACKUP_KEEP` (14) archives. Only names the
   script generates are candidates; the archive just written is never
   deleted, even under a clock gone backwards.
5. If an off-box destination is set: encrypts the new archive with `age` and
   copies it there (below).

Any failure -- database missing, snapshot not `ok`, disk full, refused or
failed off-box copy -- exits non-zero: the unit shows **failed** and the
journal says why. A failed off-box copy leaves the local archive in place.
A failed run also mails `[Skalable] échec : communication-backup.service`
(`OnFailure=skalable-alert@%n.service`), and the CRM's daily checks mail when
no run has succeeded for 36 hours. Both come from the CRM's repository
(client_manager, DEPLOYMENT.md section 11): until its `provision.sh` has
run, systemd only logs that `skalable-alert@communication-backup.service.service`
does not exist.

An upload written at the very moment tar reads it is logged as a warning
(tar exit 1) and the archive is kept; the file is in the next night's.

### Who can read what

| path | owner, mode | |
|---|---|---|
| `/usr/local/sbin/communication-backup` | root, 0755 | the script |
| `/etc/systemd/system/communication-backup.{service,timer}` | root, 0644 | |
| `/var/backups/communication/` | `comm-backup`, 0700; archives 0600 | |
| `/etc/communication/backup-env` | root:root, 0600 | this app's settings |
| `/etc/skalable/` | root:root, 0755 | shared by every Skalable app's backup |
| `/etc/skalable/backup-remote.env` | root:root, 0600 | shared off-box settings |
| `/etc/skalable/backup-remote/` | root:`skalable-backup`, 0750; files 0640 | rclone.conf, ssh key, known_hosts |

The backup runs as **`comm-backup`**, a system user created for it alone (no
login, no home, no supplementary group in `/etc/group`). The unit gives it two
supplementary groups for the run only: `ubuntu`, to read `shared/data`
(0750) and `app.db`, and `uploads/`; and `skalable-backup`, to read the
off-box credentials. It is not root -- it needs no privilege beyond reading
-- and it is not `ubuntu`:

- `ubuntu` runs the app and receives the deploys. Were the archives its own,
  a compromised app or deploy key could read or quietly rewrite every past
  night. They are in `/var/backups/communication`, which `ubuntu` cannot
  enter, and what runs (script, units, settings) is root-owned outside
  `/srv`, so `ubuntu` cannot change it either. It already owns the live data,
  so the backup gives it nothing it did not have.
- Everything the backup reads is under `ubuntu`'s control (a crafted
  `app.db`, a symlink planted in `uploads/`). It is read by a user that can
  read nothing else of note, write nowhere but `/var/backups/communication`
  (`ProtectSystem=strict`), and holds no capability.
- The two env files are read by systemd itself, as root, before it switches
  to `comm-backup`; they need no group. The credentials are read by the
  script, hence the group. `comm-backup` reads them, cannot change them.
- The app's secrets are made inaccessible to the unit: `/etc/communication/env`
  (group `ubuntu`, which the unit has) and the old `shared/env`.

What those two groups give, beyond this app:

- `ubuntu` is a whole user's group, not this app's: during a run
  `comm-backup` can read **anything group-readable by `ubuntu`** on the box,
  not only `/srv/communication` (`ProtectHome=true` hides `/home`, and the
  unit writes nowhere but its own directory). That includes every app's
  settings file under `/etc`, `root:ubuntu 0640` so that `ubuntu` can read
  its own: `/etc/communication/env`, the CRM's `/etc/client-manager/env`
  (database password) and `web-env` (session secret, mailbox password,
  Claude token), the portal's `/etc/saas/env` (`AUTH_SECRET`). The unit
  makes all of them inaccessible (`InaccessiblePaths=` on
  `/etc/communication/env`, `/etc/client-manager`, `/etc/saas`); the backup
  needs nothing there -- the CRM's `backup-env` in `/etc/client-manager` is
  read by the CRM's own backup unit, not this one. Hence the order in
  section 4: re-provision this app before the CRM and the portal move their
  settings to `/etc`. A new app with its settings under `/etc` belongs in
  that list too.
- `skalable-backup` opens `/etc/skalable/backup-remote/` -- the off-box
  credentials of **both** apps, since they are shared. Whoever runs as
  either backup user can use them. Give the destination credentials that
  can only add: an S3/B2 key without delete rights plus object lock or a
  lifecycle rule for retention, or for rsync over ssh a `command="rrsync -wo
  -no-del /srv/backups/skalable"` restriction in the destination's
  `authorized_keys`. A key that can write and delete lets the CRM's backup
  user delete this app's copies, and the other way round.

**Caveat:** until the narrowed sudoers rule of section 2 ("Systemd units
and sudo") is provisioned, `ubuntu` can become root without a password
through the old unit-install rule, and none of the above holds against it.
After that, `ubuntu` keeps its password sudo as the admin account (section
2, "What remains"), so the above holds against a shell as `ubuntu` that does
not get that password. That includes the off-box credentials **once
`provision.sh` has moved every app's settings to `/etc/<app>/`** (section 4,
"Moving the settings to /etc", and the same in the CRM's and the portal's
repositories): until then, an `EnvironmentFile` still under `/srv` lets
`ubuntu` (and so any CI key) have systemd read, as root, any root file in
`KEY=value` or INI form into a process environment it can see --
`backup-remote.env` and `rclone.conf` included (section 2, "Root files
`ubuntu` could read through systemd"). Use write-only or append-only
credentials for the destination either way, so that a key read some other
way cannot delete or rewrite the copies already there. The design does not
lean on any of this, and adds nothing to it.

The database is in SQLite's default rollback-journal mode, which a reader
without write access handles fine. Should it ever be switched to WAL, the
backup still works: without write access, sqlite opens the database
read-only and `VACUUM INTO` still produces a consistent copy.

### Settings

The unit reads two optional files, both systemd `EnvironmentFile` syntax (one
`KEY=value` per line, no quotes, no `$`), the second overriding the first:

1. `/etc/skalable/backup-remote.env` -- **shared** with the CRM's backup:
   `BACKUP_REMOTE`, `BACKUP_TOOL`, `BACKUP_AGE_RECIPIENT`, `BACKUP_SSH`,
   `RCLONE_CONFIG`.
2. `/etc/communication/backup-env` -- **this app's**: `BACKUP_KEEP`,
   `BACKUP_REMOTE_SUBDIR` and `BACKUP_DIR` go here and **only** here (in the
   shared file they would apply to the CRM too), plus anything from the
   shared file it wants different here.

The shared file serves the CRM only once its `shared-backup-env` branch
(in progress) is merged **and** its `provision.sh` re-run: until then the
CRM reads `/etc/client-manager/backup-env` alone. Deploy and provision the
two together, so both apps read the same destination and the same group.

| variable | default | |
|---|---|---|
| `BACKUP_KEEP` | 14 | archives kept on the box |
| `BACKUP_REMOTE` | empty | off-box destination; empty = no copy, no error |
| `BACKUP_REMOTE_SUBDIR` | `communication` | this app's folder under `BACKUP_REMOTE`; `remote:` gives `remote:communication`, `remote:path` gives `remote:path/communication` |
| `BACKUP_AGE_RECIPIENT` | empty | age public key; **required** with `BACKUP_REMOTE` |
| `BACKUP_TOOL` | `rclone` | `rclone` or `rsync` |
| `BACKUP_SSH` | `ssh -o BatchMode=yes` | rsync's `-e` |
| `RCLONE_CONFIG` | -- | read by rclone itself |
| `BACKUP_DIR`, `BACKUP_DB`, `BACKUP_UPLOADS` | the paths above | for tests; leave alone |

`provision.sh` writes both files with defaults if absent and never overwrites
them (the shared one may already have been written by the CRM's provision;
its template is the same, word for word, in both repositories); it
re-asserts owner and mode on every run, and warns if
`/etc/communication/backup-env` sets an off-box key (`BACKUP_REMOTE`,
`BACKUP_AGE_RECIPIENT`, `BACKUP_TOOL`, `RCLONE_CONFIG`, `BACKUP_SSH`) to
nothing, which would silently override the shared file for this app.

### Run one now, check

```bash
sudo systemctl start communication-backup.service     # blocks until done
systemctl status communication-backup.service         # "status=0/SUCCESS"
sudo journalctl -u communication-backup -n 30 --no-pager
systemctl list-timers communication-backup.timer      # next / last run
sudo ls -l /var/backups/communication/
# what is inside the newest one
sudo tar -tzvf "$(sudo ls -1 /var/backups/communication/communication-*.tar.gz | tail -1)" | head
```

A failed night shows as `failed` in `systemctl --failed`, with the reason
in the journal.

### Off-box copy

Off by default. When set, each new archive is encrypted with
[age](https://age-encryption.org) and only the `.age` file is sent -- never
the clear archive, never a sync of the directory (a wiped local directory
must not wipe the copy). With `BACKUP_REMOTE` set and no
`BACKUP_AGE_RECIPIENT`, the run **refuses** and fails. Retention at the
destination is the destination's business (a bucket lifecycle rule, say).

Files land at `<BACKUP_REMOTE>/communication/communication-<stamp>.tar.gz.age`;
the CRM's at `<BACKUP_REMOTE>/client-manager/`. One `BACKUP_REMOTE` in the
shared file therefore serves both apps -- and so does its credential: a
shared key that can write and delete can do so in **both** apps' folders.
Prefer one that can only add (see "Who can read what").

1. **On your own machine**, not the server, make the key pair and keep the
   private half safe (password manager, offline copy): without it the
   copies cannot be read.
   ```bash
   age-keygen -o skalable-backup.key     # prints "Public key: age1..."
   ```
2. On the box, credentials for the tool, in `/etc/skalable/backup-remote/`:
   - rclone: `sudo rclone config --config /etc/skalable/backup-remote/rclone.conf`
     (a remote whose token rclone never needs to rewrite -- S3, B2, SFTP; the
     file is read-only to the backup).
   - rsync over ssh: `sudo ssh-keygen -t ed25519 -N '' -f /etc/skalable/backup-remote/id_ed25519`,
     authorise its `.pub` on the destination, and pin the destination's
     host key in `/etc/skalable/backup-remote/known_hosts` (from a machine
     that already trusts it, not `ssh-keyscan` on the day). Create
     `<path>` on the destination; rsync creates the `communication/` folder
     in it, not the folders above. Better, make the key add-only there:
     `command="rrsync -wo -no-del <path>",restrict ssh-ed25519 AAAA...` in the
     destination's `authorized_keys`, and `BACKUP_REMOTE=backup@host:` (the
     folder then lands at `<path>/communication`).
3. Set the shared file (`sudo nano /etc/skalable/backup-remote.env`):
   ```
   BACKUP_REMOTE=b2:my-bucket/skalable
   BACKUP_AGE_RECIPIENT=age1...
   BACKUP_TOOL=rclone
   RCLONE_CONFIG=/etc/skalable/backup-remote/rclone.conf
   ```
   or for rsync:
   ```
   BACKUP_REMOTE=backup@host.example:/srv/backups/skalable
   BACKUP_AGE_RECIPIENT=age1...
   BACKUP_TOOL=rsync
   BACKUP_SSH=ssh -i /etc/skalable/backup-remote/id_ed25519 -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/skalable/backup-remote/known_hosts
   ```
4. Re-run `./deploy/provision.sh` (it puts the credential files to
   root:skalable-backup 0640), then run one now and check the journal ends
   with `off-box copy done`.

No restart is needed for a settings change: each run reads the files afresh.

### Restore

**Everything that writes under `/srv/communication` is done as `ubuntu`, never
as root.** `shared/`, `data/` and `uploads/` belong to `ubuntu`, so any
component under them can be a symlink `ubuntu` planted: a root `rsync`, `mv`
or `install` there would follow it and write wherever it points
(`/etc/cron.d`, say). Done as `ubuntu`, a planted link can only lead where
`ubuntu` could write anyway. The archive is read out of
`/var/backups/communication` as its owner, `comm-backup` (`sudo -u
comm-backup cat`, into a pipe), so root itself is only ever `systemctl`. The
working directory is `ubuntu`'s own and private (`mktemp -d` is 0700), never
`/tmp`.

On the box, as `ubuntu`:

```bash
D=/srv/communication/shared/data
U=/srv/communication/shared/uploads
W="$(mktemp -d ~/restore.XXXXXX)"           # private, 0700

# 1. Unpack the archive into $W. -p keeps the archived modes, so the
#    restored uploads stay group-readable for the next backup.
#    a) one of this box's archives: comm-backup reads it, ubuntu unpacks it.
sudo -u comm-backup ls -1 /var/backups/communication/   # pick one
sudo -v                                                  # password now, not mid-pipe
sudo -u comm-backup cat /var/backups/communication/communication-<stamp>.tar.gz | tar -xzp -C "$W"
#    b) an off-box copy: see below, then
#       tar -xzp -f ~/restore-in/communication-<stamp>.tar.gz -C "$W"
sqlite3 "$W/app.db" 'PRAGMA integrity_check'            # must print: ok

# 2. Stop everything that writes, and the backup (its timer and any run).
sudo systemctl stop communication-backup.timer communication-backup.service \
  communication-scheduler.timer communication-metrics.timer communication-web

# 3. The database. The current file and its journals move aside under one
#    suffix, so going back is the same moves in reverse; no stale -journal
#    or -wal is left to be replayed into the restored file.
S=".before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
for f in app.db app.db-journal app.db-wal app.db-shm; do
  if [ -e "$D/$f" ]; then mv -- "$D/$f" "$D/$f$S"; fi
done
install -m 640 "$W/app.db" "$D/app.db"                  # owned by ubuntu

# 4. Uploads: names are random and never reused, so add back what is
#    missing and delete nothing newer. The app only ever writes plain files
#    and folders, so this find, over BOTH trees, must print NOTHING. A link
#    in the archive would be put back in uploads/, which the app serves as
#    public/uploads -- a link to /etc/communication/env would publish the secrets. A link
#    already in uploads/ would be followed by rsync (as ubuntu: nothing it
#    could not write anyway, but not where it belongs). If it prints
#    anything, the merge is skipped: stop there and look (the database is
#    already in place, $W is kept for inspection). --no-links is a second
#    lock: no link is copied, whatever the find missed.
odd="$(find "$W/uploads" "$U" ! -type f ! -type d)"
if [ -z "$odd" ]; then
  rsync -a --no-links --ignore-existing "$W/uploads/" "$U/" && rm -rf "$W"
else
  printf '%s\n' "$odd"; echo "STOP: not a plain file or folder (above) -- uploads NOT restored"
fi

# 5. Start again, the backup timer included, and check.
sudo systemctl start communication-web
sudo systemctl start communication-scheduler.timer communication-metrics.timer \
  communication-backup.timer
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/login   # 200
sqlite3 "$D/app.db" 'PRAGMA integrity_check; SELECT count(*) FROM Post;'
sudo journalctl -u communication-web -n 30 --no-pager
sudo systemctl start communication-backup.service       # a fresh archive of the restored state
```

Once satisfied, delete the `*.before-restore-*` files in `$D`. To go back to
them instead: stop the services as in step 2, `rm "$D/app.db"`, then move
each `$D/<name>$S` back to `$D/<name>`, and start as in step 5. In a new
shell, `$D` and `$S` are gone: set `D` again and find the suffix with
`ls "$D"/*.before-restore-*` (`S=.before-restore-<the stamp shown>`).

**From an off-box copy**, decrypt it **on your machine** (the private key
never goes to the server) and upload the clear archive into a private
directory of `ubuntu`'s -- not `/tmp`:

```bash
age -d -i skalable-backup.key -o communication-<stamp>.tar.gz communication-<stamp>.tar.gz.age
ssh ubuntu@51.68.220.148 'mkdir -m 700 -p ~/restore-in'
scp communication-<stamp>.tar.gz ubuntu@51.68.220.148:restore-in/
```

then follow the steps above with 1b, and `rm -r ~/restore-in` at the end.

An archive from before a migration that has since run is older than the
schema: restore it, then let the next deploy (or `prisma migrate deploy`
from `/srv/communication/migrator`, as `remote-deploy.sh` does) bring it
forward.

## 7. LinkedIn token check

A LinkedIn token lasts about 60 days, and only a reconnection from the
Accounts page renews it; once it has expired, scheduled posts and metrics for
that account fail. `communication-linkedin-check.timer` checks every day
(09:00 + up to 30 min, `Persistent=true`) and mails
`[Skalable] LinkedIn : reconnexion nécessaire` when an account has expired
or expires within 7 days -- once a day while it lasts -- and
`[Skalable] LinkedIn : la vérification a échoué` when the check could not
run. Silent otherwise.

The mail goes through the **CRM's shared alert mechanism** (client_manager,
DEPLOYMENT.md section 11: the `skalable-alert` user and script,
`/etc/skalable/alerts.env`). Provision the CRM first; without it the check
runs and fails in `systemctl --failed`, but nothing is mailed, and this
`provision.sh` says so.

### Two units, two users

| unit | runs as | reads | cannot read |
|---|---|---|---|
| `communication-linkedin-check.service` | `comm-check` (+ group `ubuntu` for the run) | `shared/data/app.db`, read-only | `/etc/skalable` (SMTP password, backup credentials), every app's settings, the rest of `/srv`, `/var/backups`; no network at all |
| `communication-linkedin-alert.service` | `skalable-alert` (the CRM's) | `/etc/skalable/alerts.env`, through systemd | `/srv` (so not app.db), every app's settings, `/var/backups` |

`app.db` belongs to `ubuntu`, so a compromised app or deploy key can craft
it. The user that opens it (`sqlite3 -safe -readonly`, schema functions not
trusted) therefore holds nothing worth taking: not the SMTP password, not a
network. And the user that holds the password never opens it. The check
passes its verdict through its **exit status** alone (`0` fine, `3` expires
within 7 days, `4` expired, `1` the check failed); a non-zero status fails
the unit, whose `OnFailure=` starts the alert unit, which reads that status
with `systemctl show` and mails a fixed text for it (3 and 4 only from a
normal exit: a check killed or timed out is reported as failed). The counts and dates
(never an account id, a name or a token) are in the check's journal only:

```
LinkedIn: 1 expired (earliest 2026-11-12 17:56 UTC), 1 expiring within 7 days (first 2026-11-17 17:56 UTC)
```

`comm-check` is a system user of its own (no login, no home, owns nothing),
not `comm-backup`: a process running as `comm-backup` could rewrite the
archives it owns, or trace the backup while it runs.

Both units, `/usr/local/sbin/communication-linkedin-check` (`deploy/linkedin-check.sh`,
both modes) and the user are installed by `provision.sh` only.

### Run it now

```bash
sudo systemctl start communication-linkedin-check.service   # fails (3 or 4) when something is due
journalctl -u communication-linkedin-check -n 20 --no-pager  # the counts and dates
journalctl -u communication-linkedin-alert -n 20 --no-pager  # "alert sent: ..."
systemctl list-timers communication-linkedin-check.timer
```

### When the mail comes

On https://comm.skalable.fr/accounts:

1. **Reconnect the member**: "Connect with LinkedIn", signed in as the same
   LinkedIn member. The callback renews that member's token in place.
2. **Then re-add every LinkedIn Page** ("Add LinkedIn Page"). A Page is an
   account of its own holding a **copy** of the member's token, made when it
   was added (`addLinkedInPage`, `lib/actions.ts`); reconnecting the member
   does not touch it, so a Page keeps its old token -- and keeps the alert
   going -- until it is added again, which copies the new one in place
   (same Page, nothing lost). Caveat: the Page picker leaves out Pages
   already added. The form by organization id, shown when the picker is not
   available (Community Management not approved, or listing failed), takes
   any Page; when only the picker shows, a Page can be re-added only by
   removing it first.
3. **An account no longer used**: "Remove" it, and the alert stops. Removing
   deletes its post targets with it (scheduled and published posts to that
   account, and their metrics): do not use it to refresh a Page you still
   publish to.

**Until then, the mail comes every day** -- including for an account that
has already expired in production today -- and
`communication-linkedin-check.service` stays **failed**, so
`systemctl --failed` lists it and `systemctl is-system-running` says
`degraded`. Both clear at the first silent run after the reconnection, the
re-adding or the removal (start one by hand to clear them at once:
`sudo systemctl start communication-linkedin-check.service`).

Not done here, an app change for later: make the LinkedIn callback refresh
the Pages that borrow the reconnected member's token, or let the picker
offer an already-added Page for refresh.

### WAL

The database is in rollback-journal mode today, where the check's ordinary
read-only open always works. Should it be switched to WAL, a reader that
cannot write the directory (`comm-check` cannot, by design) can open it only
while its `-wal` and `-shm` files exist, that is while the app has it open.
With no `-wal` file, the check retries with `immutable=1`, exact then (the
main file holds every committed write). It never uses `immutable=1`
otherwise: that ignores the `-wal` and would read stale dates -- measured on
SQLite 3.46: a row still in the `-wal` was missed.

Tested in a throwaway Ubuntu 26.04 container (systemd 259, uutils
coreutils, SQLite 3.46), the VPS's release, against a local SMTPS server:
not yet on the VPS.
