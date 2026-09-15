import { NextResponse, type NextRequest } from "next/server";
import { rejectUnlessScheduler } from "@/lib/cron-auth";
import { refreshLinkedInMetrics } from "@/lib/monitor";

// The monitor's entry point: re-reads every LinkedIn post's engagement and
// stores a snapshot. On the VPS communication-metrics.timer calls this once
// an hour (see deploy/); locally scripts/scheduler.ts does the same without
// HTTP. Same bearer gate as publish-due.

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const rejected = rejectUnlessScheduler(request);
  if (rejected) return rejected;

  const { refreshed, failed } = await refreshLinkedInMetrics();
  console.log(`[monitor] refreshed ${refreshed.length}, failed ${failed.length}`);
  return NextResponse.json({ refreshed, failed });
}
