// The portal's token is a contract owned by another repository
// (Skalabledev/saas_portal, lib/auth.ts). This pins what this side accepts:
// the same golden vector the portal's own test uses, plus the grant rules
// that decide who gets past proxy.ts.
//
//   npx tsx scripts/test-portal-session.ts

import { createHmac } from "crypto";
import {
  grantsThisTool,
  portalSsoEnabled,
  verifyPortalSession,
} from "../lib/portal-session";

const SECRET = "golden-vector-secret-for-format-contract-test";
const GOLDEN =
  "eyJ1c2VyIjoiaHVnbyIsImV4cCI6NDEwMzA0OTYwMH0.udsHoX87u1vx-LeWcgjCXx8PW7g0o96jazbxk55OZBw";

function mint(payload: object, secret = SECRET): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}`);
};

// --- off until configured ---------------------------------------------------

delete process.env.PORTAL_AUTH_SECRET;
check("SSO is off with no secret", !portalSsoEnabled());
check("...and no token verifies then", verifyPortalSession(GOLDEN) === null);

process.env.PORTAL_AUTH_SECRET = "short";
check("a secret under 32 chars does not switch it on", !portalSsoEnabled());

// --- the contract ------------------------------------------------------------

process.env.PORTAL_AUTH_SECRET = SECRET;
check("SSO is on with the shared secret", portalSsoEnabled());

const golden = verifyPortalSession(GOLDEN);
check("the portal's golden token verifies", golden !== null);
check("...and carries its user", golden?.user === "hugo");

const exp = Math.floor(Date.now() / 1000) + 3600;
check("rejects an expired token", verifyPortalSession(mint({ user: "hugo", exp: 1 })) === null);
check("rejects a token with no user", verifyPortalSession(mint({ exp })) === null);
check("rejects another secret's token", verifyPortalSession(mint({ user: "hugo", exp }, "x".repeat(40))) === null);
check("rejects a tampered signature", verifyPortalSession(`${GOLDEN}x`) === null);
check("rejects garbage", verifyPortalSession("nonsense") === null);

// --- grants ------------------------------------------------------------------

delete process.env.PORTAL_TOOL_ID;
check("no session grants nothing", !grantsThisTool(null));
check("an absent tools claim means allow (pre-grant tokens)", grantsThisTool(golden));
check("an empty tools claim is a grant of nothing", !grantsThisTool({ user: "hugo", exp, tools: [] }));
check("a grant naming this tool is accepted", grantsThisTool({ user: "hugo", exp, tools: ["communication"] }));
check("a grant naming other tools only is refused", !grantsThisTool({ user: "hugo", exp, tools: ["clients"] }));

process.env.PORTAL_TOOL_ID = "comm-staging";
check("PORTAL_TOOL_ID overrides the id checked", grantsThisTool({ user: "hugo", exp, tools: ["comm-staging"] }));

console.log(failures === 0 ? "\nall passed" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
