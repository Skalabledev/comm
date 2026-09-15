import { NextResponse, type NextRequest } from "next/server";
import { rejectUnlessScheduler } from "@/lib/cron-auth";
import { publishDuePosts } from "@/lib/publish";

// The scheduler's entry point. Nothing in the web process runs on a clock;
// something outside has to call this once a minute -- on the VPS that is
// communication-scheduler.timer (see deploy/), locally scripts/scheduler.ts
// does the same job without going through HTTP.
//
// Gated by lib/cron-auth.ts: a bearer token equal to SCHEDULER_SECRET.

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const rejected = rejectUnlessScheduler(request);
  if (rejected) return rejected;

  const published = await publishDuePosts();
  if (published.length > 0) console.log(`[scheduler] published ${published.join(", ")}`);
  return NextResponse.json({ published });
}
