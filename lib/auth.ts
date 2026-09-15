// Session and password primitives. Deliberately dependency-free: Proxy runs on
// the Node.js runtime in Next 16, so node:crypto is available everywhere this
// is imported (proxy.ts, server actions, server components).
//
// Single operator, one username, one password, a stateless signed cookie. If
// this ever grows to real multi-user auth, move to a session table and an auth
// library rather than extending this.
//
// The Skalable portal (saas.skalable.fr) uses this exact scheme for its own
// cookie, and lib/portal-session.ts verifies that one. Keep the token format
// identical across the tools: the moment it drifts, a shared session stops
// being a small change.

import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "crypto";

// This app's own cookie, from its own /login. Distinct from the portal's
// `skalable_session`, which is only ever read (see lib/portal-session.ts).
export const SESSION_COOKIE = "comm_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    throw new Error(
      "AUTH_SECRET is missing or too short (need >= 32 chars). " +
        "Generate one with: openssl rand -base64 32",
    );
  }
  return s;
}

function sign(data: string): string {
  return createHmac("sha256", secret()).update(data).digest().toString("base64url");
}

/** Compare two strings without leaking length or content through timing. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  // timingSafeEqual throws on length mismatch, which would itself be a leak;
  // hash both sides to a fixed width first.
  const ah = createHmac("sha256", secret()).update(ab).digest();
  const bh = createHmac("sha256", secret()).update(bb).digest();
  return timingSafeEqual(ah, bh);
}

export type Session = {
  user: string;
  exp: number;
};

export function createSessionToken(user: string): string {
  const payload: Session = {
    user,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** Returns the session, or null if the token is absent, forged or expired. */
export function verifySessionToken(token: string | undefined): Session | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;

  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  if (!safeEqual(mac, sign(body))) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Session;
    if (typeof parsed.exp !== "number" || parsed.exp < Date.now() / 1000) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export const SESSION_MAX_AGE = SESSION_TTL_SECONDS;

// --- password ---------------------------------------------------------------
// Stored as scrypt:<saltHex>:<hashHex> in AUTH_PASSWORD_HASH. scrypt is
// memory-hard and built into Node, so no bcrypt/argon2 native dependency.
//
// The separator is ':' rather than the conventional '$' on purpose. This value
// lives in an env file that deploy/remote-deploy.sh sources with `set -a; .`,
// and the shell would expand a '$'-prefixed segment to nothing -- silently
// corrupting the hash so every login fails.

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;

  const expected = Buffer.from(hashHex, "hex");
  if (expected.length !== SCRYPT_KEYLEN) return false;

  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), SCRYPT_KEYLEN);
  return timingSafeEqual(actual, expected);
}

export function checkCredentials(user: string, password: string): boolean {
  const expectedUser = process.env.AUTH_USERNAME;
  const stored = process.env.AUTH_PASSWORD_HASH;
  if (!expectedUser || !stored) {
    throw new Error("AUTH_USERNAME / AUTH_PASSWORD_HASH are not configured");
  }
  // Evaluate both sides regardless of the username result, so a wrong username
  // and a wrong password take the same time.
  const userOk = safeEqual(user, expectedUser);
  const passOk = verifyPassword(password, stored);
  return userOk && passOk;
}
