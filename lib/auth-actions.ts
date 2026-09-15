"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  checkCredentials,
  createSessionToken,
  verifySessionToken,
  type Session,
} from "@/lib/auth";

// Per-process, in-memory throttle. Next may run several workers, so this is a
// speed bump rather than a guarantee -- enough to make online guessing of a
// long random password hopeless, not a substitute for a real rate limiter.
const attempts = new Map<string, { count: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 10;

function throttled(key: string): boolean {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.first > WINDOW_MS) {
    attempts.set(key, { count: 1, first: now });
    return false;
  }
  rec.count += 1;
  return rec.count > MAX_ATTEMPTS;
}

export async function login(formData: FormData) {
  const user = String(formData.get("username") ?? "");
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "");

  // Only same-site paths. A protocol-relative "//evil" would be an open
  // redirect, so anything not starting with exactly one "/" goes home.
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";

  if (throttled("login")) {
    redirect(`/login?error=throttled${next ? `&next=${encodeURIComponent(next)}` : ""}`);
  }

  if (!checkCredentials(user, password)) {
    // Blunt the timing difference and slow down scripted guessing.
    await new Promise((r) => setTimeout(r, 400));
    redirect(
      `/login?error=invalid&u=${encodeURIComponent(user)}${
        next ? `&next=${encodeURIComponent(next)}` : ""
      }`,
    );
  }

  attempts.delete("login");

  const store = await cookies();
  store.set(SESSION_COOKIE, createSessionToken(user), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });

  redirect(safeNext);
}

export async function logout() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  redirect("/login");
}

/**
 * Authorisation check for use inside pages, route handlers and actions.
 * proxy.ts already redirects unauthenticated traffic, but it is a network-edge
 * gate: anything that matters should verify for itself rather than trust it.
 */
export async function requireSession(): Promise<Session> {
  const store = await cookies();
  const session = verifySessionToken(store.get(SESSION_COOKIE)?.value);
  if (!session) redirect("/login");
  return session;
}
