import { randomUUID } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getLinkedInAuthorizationUrl } from "@/lib/linkedin";

// The OAuth `state`, kept in a short-lived cookie so the callback can prove
// the round trip started here. Read by ../callback/route.ts.
export const STATE_COOKIE = "li_oauth_state";

export async function GET() {
  const state = randomUUID();

  const store = await cookies();
  store.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });

  return NextResponse.redirect(getLinkedInAuthorizationUrl(state));
}
