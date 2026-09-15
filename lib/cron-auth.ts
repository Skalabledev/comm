import { createHmac, timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";

// The gate on /api/cron/*. Those routes sit outside proxy.ts's session check
// (a timer has no browser session), so they carry their own: a bearer token
// equal to SCHEDULER_SECRET. Unset means the scheduler is off and the routes
// say so, rather than silently accepting anyone.

function authorised(request: NextRequest): boolean | null {
  const secret = process.env.SCHEDULER_SECRET;
  if (!secret || secret.length < 32) return null;

  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  // Hash both sides to a fixed width: timingSafeEqual throws on a length
  // mismatch, and the length of the secret is not something to leak.
  const a = createHmac("sha256", secret).update(given).digest();
  const b = createHmac("sha256", secret).update(expected).digest();
  return timingSafeEqual(a, b);
}

/** The response to send back instead of running, or null when the caller may proceed. */
export function rejectUnlessScheduler(request: NextRequest): NextResponse | null {
  const ok = authorised(request);
  if (ok === null) {
    return NextResponse.json(
      { error: "SCHEDULER_SECRET is not configured" },
      { status: 503 },
    );
  }
  if (!ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
