// Next 16 renamed Middleware to Proxy; this file must sit at the project root,
// alongside app/. It runs on the Node.js runtime, so node:crypto works here.
//
// Every request passes through here before any route renders, which is what
// makes this a complete gate rather than a per-page check somebody can forget
// to add. It replaced the nginx basic-auth prompt.
//
// Two things can authenticate a visitor:
//   1. this app's own cookie from /login (lib/auth.ts) -- the break-glass, so
//      a portal outage cannot lock every tool at once;
//   2. a session from the Skalable portal -- the normal path, and the reason
//      signing in at saas.skalable.fr is enough to reach this app.
// The local check runs first only because it is cheaper, not because it ranks.

import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";
import {
  grantsThisTool,
  PORTAL_SESSION_COOKIE,
  portalDeniedUrl,
  portalLoginUrl,
  portalSsoEnabled,
  SSO_MARKER,
  verifyPortalSession,
} from "@/lib/portal-session";

export function proxy(request: NextRequest) {
  // A portal session is only good here if it also *grants* this tool. That
  // check has to live at the tool: the portal filtering its launcher decides
  // what is drawn, and anyone can type this hostname instead.
  const portal = verifyPortalSession(
    request.cookies.get(PORTAL_SESSION_COOKIE)?.value,
  );
  const granted = grantsThisTool(portal);

  const authenticated =
    verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value) !== null ||
    granted;

  // Did this request arrive back from a portal round trip?
  const returned = request.nextUrl.searchParams.has(SSO_MARKER);

  if (authenticated) {
    // Drop the marker, so it does not stick to every deep link that was ever
    // reached by way of the portal.
    if (returned) {
      const clean = request.nextUrl.clone();
      clean.searchParams.delete(SSO_MARKER);
      return NextResponse.redirect(clean);
    }
    return NextResponse.next();
  }

  // Signed in at the portal, but not entitled to this app. This is a different
  // answer from "not signed in", and it matters: sending them to the portal's
  // login would find a perfectly good session and send them straight back,
  // forever. Send them to the launcher, which shows what they can open.
  if (portal && !granted) {
    return NextResponse.redirect(portalDeniedUrl());
  }

  // Normal path: hand the visitor to the portal, which owns the login form.
  //
  // Unless we have already been there. Coming back from the portal still
  // anonymous means the hand-off is broken -- almost always PORTAL_AUTH_SECRET
  // not matching the portal's AUTH_SECRET. Bouncing again would loop forever,
  // so fall through to the local login, which still works.
  if (portalSsoEnabled() && !returned) {
    return NextResponse.redirect(portalLoginUrl(request.nextUrl));
  }

  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  // Send the user back where they were aiming once they authenticate.
  const target = request.nextUrl.pathname + request.nextUrl.search;
  if (target && target !== "/") login.searchParams.set("next", target);
  if (returned) login.searchParams.set("error", "sso");

  return NextResponse.redirect(login);
}

export const config = {
  // Everything except the login page itself, the scheduler endpoint (which
  // has no browser behind it and carries its own bearer secret -- see
  // app/api/cron), Next's own static output, and the favicon. The LinkedIn
  // OAuth routes are gated too: only a signed-in operator may connect an
  // account.
  matcher: ["/((?!login|api/cron|_next/static|_next/image|favicon.ico).*)"],
};
