# Skalable Communication

The publishing tool behind **comm.skalable.fr**: write a post once, pick the
connected social accounts it goes to, then send it now or park it for later.

LinkedIn is the network that works end to end -- real OAuth, media upload,
posting as a member or as a Page. Bluesky, Mastodon and X exist in the schema
and the account form so their tokens can be kept in one place, but publishing
to them is not implemented yet: a target on one of those fails with a clear
message rather than pretending.

Styled from the Skalable design system (the `skalable-design-system` skill,
whose source of truth is `skalable-web-centdeux/src/app/globals.css`): Tailwind
alone, no shadcn, no base-ui, and a `cn()` that **joins rather than merges**.
There is no `tailwind-merge` here, so two classes setting the same property
resolve by stylesheet order, not argument order -- which is why each
`components/ui/*` file keeps one group of classes per property.

> This repository was rebuilt from the deployed artifact after the original
> checkout was lost. The pages, actions, proxy and design tokens were recovered
> from the production bundle and verified against it string for string; the
> comments and file layout follow the sibling `saas_portal` repository, which
> was written from this app. See "Provenance" at the end.

---

## Local development

```bash
./scripts/dev.sh          # http://localhost:3000
./scripts/dev.sh -p 3005  # a different port
./scripts/dev.sh --build  # production build + next start
```

The first run copies `.env.example` to `.env`, generates a username, a
password and a signing secret (and prints the password), generates the Prisma
client and applies the migrations to `dev.db`. Without the `AUTH_*` block the
app 500s on every request, so the script does it for you.

LinkedIn is off locally until the `LINKEDIN_*` block is filled in -- see
"Connecting LinkedIn". Everything else works without it.

```bash
npm test                  # pins the two session-token formats (see below)
npm run scheduler         # publishes due posts, refreshes metrics hourly; see "Scheduling" and "Monitoring"
```

## Routes

| Route | What it does |
|---|---|
| `/` | The post list, newest first, with each target's status and a "Publish now" button on anything not yet out. Requires a session. |
| `/compose` | Content, an optional attachment, the accounts to post to, and an optional time. Saves as `DRAFT`, or `SCHEDULED` when a time is set. |
| `/monitor` | Every post that went out to LinkedIn, with its impressions, reach, reactions, comments, reshares and clicks as LinkedIn last reported them, and the movement since the reading before. "Refresh now" re-reads on the spot. |
| `/accounts` | Connected accounts. Connects LinkedIn by OAuth, adds a LinkedIn Page on top of a connected member, and takes other networks' tokens by hand. |
| `/login` | This app's own username/password form. Unauthenticated. |
| `/api/auth/linkedin/start` | Sets the OAuth `state` cookie and sends the browser to LinkedIn. `/api/auth/linkedin/callback` finishes it and upserts the account. Both gated: only a signed-in operator connects accounts. |
| `/api/cron/publish-due` | `POST` with `Authorization: Bearer $SCHEDULER_SECRET`: publishes every scheduled post whose time has come. What the systemd timer calls; see "Scheduling". |
| `/api/cron/refresh-metrics` | `POST`, same bearer: re-reads engagement for every LinkedIn post and stores a snapshot. Called once an hour; see "Monitoring". |

Everything except `/login`, `/api/cron/*` (which has its own bearer gate) and
Next's own assets is gated by `proxy.ts`.

## The data model

Four tables, in SQLite (`prisma/schema.prisma`):

| | |
|---|---|
| `Account` | One row per destination: network, label, the network's own id (`externalId`), the token. `authorUrn` is LinkedIn-only and turns a member's token into a Page account. `(network, externalId)` is unique, so reconnecting refreshes the token rather than duplicating the row. |
| `Post` | The content, an optional attachment (`mediaUrl` under `public/uploads`, plus its type and original name), a status and an optional `scheduledAt`. |
| `PostTarget` | One per (post, account): its own status, the remote post id once it is out, and the error message when it is not. `metricsCheckedAt` / `metricsError` record the last attempt to read it back. |
| `MetricSnapshot` | One reading of a target's engagement, as LinkedIn reported it at `fetchedAt`. Kept as a history so the monitor can show movement. Every count is nullable, because which ones LinkedIn returns depends on the account and its scopes -- "not reported" is not 0. |

A post's status is derived from its targets after each publish attempt
(`lib/publish.ts`): all `POSTED` means `POSTED`, any `FAILED` means `FAILED`,
otherwise it keeps what it had. Each target is its own attempt, so one network
failing never blocks another, and pressing "Publish now" again only retries
the ones that did not go out.

Tokens are stored in the clear. The database is the operator's own, on a box
only they can reach, and the tokens have to be sent to the networks as-is --
encrypting them at rest with a key in the same env file would be theatre.

## Connecting LinkedIn

1. Create an app at <https://www.linkedin.com/developers/> and add the two
   self-serve products, **Sign In with LinkedIn using OpenID Connect** and
   **Share on LinkedIn**. Together they give `openid profile w_member_social`,
   which is enough to post to the member's own profile.
2. Register `<APP_BASE_URL>/api/auth/linkedin/callback` as an authorised
   redirect URL, and put the client id and secret in `.env` (locally) or
   `/etc/communication/env` (production, `sudoedit`).
3. "Connect with LinkedIn" on `/accounts`.

Posting **as a Page** needs `w_organization_social`, which is part of the
Community Management API and has to be approved by LinkedIn. Until it is,
leave `LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED` unset: asking for a scope the
app has not been granted makes the whole consent screen fail. Once approved,
set it to `true` and reconnect the member so the new scopes land on the
token. "Add LinkedIn Page" on `/accounts` then lists the Pages that member
administers (`GET /rest/organizationAcls`, needing `rw_organization_admin`)
and adds the chosen one; if LinkedIn refuses the listing -- typically a token
from before the approval -- the form falls back to the numeric organization
id from the Page's admin URL. A Page account borrows the member's token and
only differs in `authorUrn` (`urn:li:organization:<id>`).

Publishing (`lib/linkedin.ts`) speaks the versioned REST API
(`LinkedIn-Version: 202606`). LinkedIn retires a version roughly a year after
release; when calls start failing with 426, bump the constant. Images and
documents are uploaded first through `initializeUpload`, and the post
references the returned urn. Access tokens last 60 days and the app does not
refresh them: the account list shows the expiry, and reconnecting is the fix.

## Scheduling

A post with a time is saved as `SCHEDULED` and nothing else happens inside
the web process: nothing in it runs on a clock. The scheduler is
`POST /api/cron/publish-due`, which publishes every due post through the same
`lib/publish.ts` the "Publish now" button uses, and something outside has to
call it once a minute:

- **On the VPS**, `communication-scheduler.timer` fires
  `communication-scheduler.service`, a oneshot `curl` against the local port
  with `Authorization: Bearer $SCHEDULER_SECRET` (both in `deploy/`). Because
  the endpoint lives in the app, deploying the web service deploys the
  scheduler; there is no second artifact.
- **Locally**, `npm run scheduler` (or `npx tsx scripts/scheduler.ts --once`)
  calls the same function directly, no HTTP and no secret needed.

The route sits outside `proxy.ts`'s gate -- a timer has no browser session --
and carries its own: the bearer token must equal `SCHEDULER_SECRET`. With the
variable unset the route answers 503 and scheduled posts simply wait for
"Publish now".

A post whose targets all fail flips to `FAILED` and drops out of the due
query, so a broken token is not retried every minute forever; "Publish now"
on the list is the manual retry.

## Monitoring

`/monitor` lists every target that went out to LinkedIn and what LinkedIn
says about it. The numbers come from three read endpoints in `lib/linkedin.ts`,
chosen by `lib/monitor.ts` according to the account:

| Account | Endpoint | Scope | Gives |
|---|---|---|---|
| Member | `memberCreatorPostAnalytics` | `r_member_postAnalytics` | impressions, members reached, reactions, comments, reshares |
| Page | `organizationalEntityShareStatistics` | `rw_organization_admin` | impressions, unique impressions, reactions, comments, reshares, clicks |
| Page, fallback | `socialActions` (batch) | `r_organization_social` | reactions, comments |

All three are part of the Community Management API, so they need the same
approval as posting as a Page: with `LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED`
set to `true` the OAuth start asks for the scopes, and a member connected
**before** the flag was flipped has to reconnect for the new scopes to land
on the token. Until then every read comes back 403, which the page shows
under the post with a pointer here; nothing else breaks, and publishing is
unaffected. LinkedIn keeps `r_member_social` (reading a member's own
reactions and comments the cheap way) for partners, which is why members go
through the analytics API and cost one call per metric.

Each successful read is a `MetricSnapshot`; the page shows the newest and
the difference to the one before it, per post and summed at the top. A
failed read is recorded on the target (`metricsError`) and does not touch its
history. Rows are read once an hour:

- **On the VPS**, `communication-metrics.timer` fires
  `communication-metrics.service`, a `curl` against
  `POST /api/cron/refresh-metrics` with the same `SCHEDULER_SECRET` bearer as
  the scheduler (both in `deploy/`).
- **Locally**, `npm run scheduler` includes the hourly pass, and
  `npx tsx scripts/scheduler.ts --metrics` runs one and exits.

"Refresh now" on the page runs the same pass on demand.

## Signing in

Two things let a visitor in, checked in `proxy.ts` on every request:

1. **The Skalable portal session.** Sign in at saas.skalable.fr and the
   `skalable_session` cookie (scoped to `.skalable.fr`) is accepted here,
   provided its `tools` claim names this app (`PORTAL_TOOL_ID`, default
   `communication`). A token with **no** `tools` claim predates per-user grants
   and is allowed; an **empty** list is a real grant of nothing.
2. **This app's own login** at `/login`, kept as the break-glass so a portal
   outage cannot lock every tool at once. It sets `comm_session`, a stateless
   signed cookie with the same format as the portal's, valid for seven days.

An anonymous visitor is sent to the portal's login with `?next=` pointing back
here plus an `sso=1` marker. If they come back still anonymous -- almost always
`PORTAL_AUTH_SECRET` not matching the portal's `AUTH_SECRET` -- the marker
stops the loop and they get this app's own form with an explanation. A visitor
signed in at the portal but not granted this tool goes to the launcher with
`?denied=communication`, never to a login page they would bounce off.

The whole trust model is the shared secret. `lib/portal-session.ts` verifies
the portal's signature with it; with it unset, single sign-on is simply off
and the app behaves as it did before the portal existed. The token format is
a contract owned by the portal's repository; `scripts/test-portal-session.ts`
pins what this side accepts, and `scripts/test-session-format.ts` pins this
app's own cookie. Both run in CI.

The header shows the navigation and "Sign out" only with a `comm_session`; a
portal-only visitor sees the bare header, but every page is reachable by URL.

## Deployment

Deploys to the shared VPS on every push to `main`, via
`.github/workflows/deploy.yml`. DEPLOYMENT.md has the whole procedure; the
short version:

| | |
|---|---|
| Live URL | https://comm.skalable.fr |
| Service | `communication-web.service` on **127.0.0.1:3001**; `communication-scheduler.timer` calls it once a minute |
| Release root | `/srv/communication/releases/<sha>`, symlinked as `current` |
| Config | `/etc/communication/env` (root:ubuntu 0640, `sudoedit`; DEPLOYMENT.md section 4) |
| Database | `/srv/communication/shared/data/app.db` (SQLite), snapshotted before every migration into `shared/backups` |
| Uploads | `/srv/communication/shared/uploads`, symlinked as `public/uploads` in each release |
| Backups | nightly archive of the database + uploads in `/var/backups/communication`, optional encrypted off-box copy (DEPLOYMENT.md section 6) |

The build runs on GitHub's runners because the VPS has node but no npm --
and it must run on the **same Node major as the VPS (22)**: `better-sqlite3`
is a native addon shipped inside the traced `node_modules`, and a mismatched
ABI fails at startup.

## Provenance

The original checkout lived at `test/communication` in the `skalable_workspace`
monorepo, which is gone. This tree was reconstructed on 15 September 2026 from:

- the production bundle at `/srv/communication/releases/b96c839` -- Turbopack
  keeps component names, class strings, copy and control flow, so every page,
  action, route and the proxy were transcribed from it and the rebuilt bundle
  diffed back against it (identical set of JSX strings; rendered `/login`
  identical to production);
- the `migrator/` tree on the VPS, which carries `prisma/schema.prisma` and
  the migrations verbatim;
- `bin/remote-deploy.sh`, the systemd unit and the nginx site, copied from the
  VPS as they run;
- the sibling `saas_portal` and `client_manager` repositories, written from
  this app and sharing its `components/ui`, `lib/auth.ts`, `globals.css`,
  deploy scripts and conventions -- used for comments, file layout and the
  parts a bundle cannot contain (`scripts/`, `deploy/provision.sh`, CI).

What could not be recovered: the original README and any other docs, and any
script that was never bundled. The scheduler (`app/api/cron`, the systemd
timer, `scripts/scheduler.ts`) is new -- `node-cron` was in the original
`devDependencies`, so something like it existed, but nothing was deployed and
this one is written fresh.
