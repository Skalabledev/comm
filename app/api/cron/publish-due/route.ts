import { createHmac, timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { publishDuePosts } from "@/lib/publish";

// The scheduler's entry point. Nothing in the web process runs on a clock;
// something outside has to call this once a minute -- on the VPS that is
// communication-scheduler.timer (see deploy/), locally scripts/scheduler.ts
// does the same job without going through HTTP.
//
// It sits outside proxy.ts's gate (there is no browser session on a timer),
// so it carries its own: a bearer token equal to SCHEDULER_SECRET. Unset
// means the scheduler is off and the route says so, rather than silently
// accepting anyone.

export const dynamic = "force-dynamic";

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

export async function POST(request: NextRequest) {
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

  const published = await publishDuePosts();
  if (published.length > 0) console.log(`[scheduler] published ${published.join(", ")}`);
  return NextResponse.json({ published });
}
