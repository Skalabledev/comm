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
| `saas-web` | 3002 | the portal |
| `client-manager-api` / `-web` | 3010 / 3011 | the CRM |

Nothing here touches the other three -- different port, different service,
different nginx file -- but run `nginx -t` before any reload, because a broken
config takes all of them down.

Layout under `/srv/communication`:

```
bin/remote-deploy.sh      installed by the workflow on every deploy
units/                    the systemd units from deploy/, shipped on every deploy;
                          remote-deploy.sh installs the ones that changed
current -> releases/<sha>
releases/<sha>/           server.js, .next/, node_modules/, public/
migrator/                 prisma CLI + prisma/ + prisma.config.ts, for migrate deploy
shared/env                secrets, systemd EnvironmentFile syntax (chmod 600)
shared/data/app.db        the database
shared/uploads/           user media; every release's public/uploads is a symlink here
shared/backups/           pre-<sha>.db snapshots, last ten kept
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
re-running it is safe and is how a fresh box would be set up:

```bash
scp -r deploy ubuntu@51.68.220.148:/tmp/communication-deploy
ssh ubuntu@51.68.220.148

DOMAIN=comm.skalable.fr \
DEPLOY_PUBKEY="$(cat ~/.ssh/communication_deploy.pub)" \
  bash /tmp/communication-deploy/provision.sh
```

It creates the directory tree, writes `shared/env` with `CHANGE_ME`
placeholders (and leaves an existing one alone), installs the deploy key, a
sudoers rule limited to what `remote-deploy.sh` runs (restart the service,
install a unit, reload, enable the timers), the systemd units, and -- once
the certificate exists -- the nginx site.

After that first install the units are owned by deploys, not by
`provision.sh`: the workflow ships `deploy/*.service` and `deploy/*.timer` to
`units/`, and `remote-deploy.sh` installs whichever differ from
`/etc/systemd/system`, reloads, enables both timers and restarts a changed
one. Editing a unit is therefore a normal commit to `main`.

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

`/srv/communication/shared/env`, read by the unit as an `EnvironmentFile`.
systemd's parser is simpler than dotenv's: one line per value, no `export`, no
shell interpolation, quotes stripped. `remote-deploy.sh` also sources it with
`set -a; .` before migrating, which is why `AUTH_PASSWORD_HASH` uses `:` and
never `$` as a separator.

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
SQLite file can capture a torn write -- and keeps the last ten. To restore one,
stop the service, copy the snapshot over `app.db`, start it.

The unit runs with `ProtectSystem=strict`, so the process can write only to
`shared/` and `releases/` (the latter for `.next/cache`). Adding a new writable
location means adding a `ReadWritePaths=` line, or the app fails with EROFS.
