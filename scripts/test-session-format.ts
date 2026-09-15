// This app's own session cookie (comm_session) uses the same token format as
// the Skalable portal's, on purpose. Pinning it here catches an accidental
// change to lib/auth.ts before it ships.
//
//   npx tsx scripts/test-session-format.ts

import { createSessionToken, verifySessionToken } from "../lib/auth";

const SECRET = "golden-vector-secret-for-format-contract-test";

// Minted with the secret above, expiring in 2100. Any change to the payload
// shape, the encoding, the separator or the MAC makes this stop verifying.
const GOLDEN =
  "eyJ1c2VyIjoiaHVnbyIsImV4cCI6NDEwMzA0OTYwMH0.udsHoX87u1vx-LeWcgjCXx8PW7g0o96jazbxk55OZBw";

process.env.AUTH_SECRET = SECRET;

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}`);
};

const golden = verifySessionToken(GOLDEN);
check("the golden token still verifies", golden !== null);
check("...and still carries its user", golden?.user === "hugo");

const [body, mac, ...rest] = GOLDEN.split(".");
check("shape is exactly two dot-separated segments", rest.length === 0);
check(
  "both segments are base64url",
  /^[A-Za-z0-9_-]+$/.test(body) && /^[A-Za-z0-9_-]+$/.test(mac),
);

const fresh = createSessionToken("hugo");
check("a freshly minted token verifies", verifySessionToken(fresh)?.user === "hugo");

check("rejects a tampered payload", verifySessionToken(`${body}x.${mac}`) === null);
check("rejects a tampered signature", verifySessionToken(`${body}.${mac}x`) === null);
check("rejects a missing signature", verifySessionToken(body) === null);
check("rejects garbage", verifySessionToken("nonsense") === null);
check("rejects undefined", verifySessionToken(undefined) === null);

process.env.AUTH_SECRET = "a-completely-different-secret-of-sufficient-length";
check("rejects the golden token under another secret", verifySessionToken(GOLDEN) === null);

console.log(failures === 0 ? "\nall passed" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
