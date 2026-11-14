// Generates the AUTH_* values for /etc/communication/env. Run with:
//   npx tsx scripts/auth-credentials.ts [password]
// With no argument a strong password is generated for you.
//
// Only the hash goes on the server; the password itself is never stored.
//
// AUTH_SECRET signs this app's own cookie (comm_session). It is unrelated to
// PORTAL_AUTH_SECRET, which must be copied from the portal, not generated here.

import { randomBytes } from "crypto";
import { hashPassword } from "../lib/auth";

const password = process.argv[2] ?? randomBytes(15).toString("base64url");
const secret = randomBytes(32).toString("base64");

console.log(`# password (store in a password manager, it is not recoverable):`);
console.log(`#   ${password}`);
console.log(`AUTH_USERNAME=hugo`);
console.log(`AUTH_PASSWORD_HASH=${hashPassword(password)}`);
console.log(`AUTH_SECRET=${secret}`);
