import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { exchangeLinkedInCode, getLinkedInUserInfo } from "@/lib/linkedin";
import { STATE_COOKIE } from "../start/route";

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  const store = await cookies();
  const expectedState = store.get(STATE_COOKIE)?.value;
  store.delete(STATE_COOKIE);

  // The user declined on LinkedIn's consent screen, or the app is
  // misconfigured there. Either way LinkedIn tells us which.
  if (error) {
    return NextResponse.redirect(
      new URL(`/accounts?error=${encodeURIComponent(error)}`, url),
    );
  }

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(
      new URL("/accounts?error=invalid_oauth_state", url),
    );
  }

  try {
    const token = await exchangeLinkedInCode(code);
    const me = await getLinkedInUserInfo(token.access_token);
    const expiresAt = new Date(Date.now() + token.expires_in * 1000);

    // Reconnecting the same member refreshes the token in place rather than
    // creating a duplicate -- (network, externalId) is unique.
    await prisma.account.upsert({
      where: {
        network_externalId: { network: "LINKEDIN", externalId: me.sub },
      },
      create: {
        network: "LINKEDIN",
        externalId: me.sub,
        label: me.name ?? `LinkedIn (${me.sub})`,
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? null,
        expiresAt,
      },
      update: {
        label: me.name ?? `LinkedIn (${me.sub})`,
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? null,
        expiresAt,
      },
    });

    return NextResponse.redirect(new URL("/accounts?connected=linkedin", url));
  } catch (err) {
    console.error("LinkedIn OAuth callback failed", err);
    return NextResponse.redirect(
      new URL("/accounts?error=linkedin_connect_failed", url),
    );
  }
}
