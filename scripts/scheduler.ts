// Publishes scheduled posts when their time comes. Not part of the web
// process: run it alongside, locally or as its own service.
//
//   npx tsx scripts/scheduler.ts            # every minute, forever
//   npx tsx scripts/scheduler.ts --once     # one pass, then exit (cron-friendly)
//
// Loads .env like the app does, so DATABASE_URL and the LinkedIn credentials
// come from the same place. Each due post goes through lib/publish.ts, exactly
// as the "Publish now" button does, so the two paths cannot drift.

import "dotenv/config";
import cron from "node-cron";
import { prisma } from "../lib/prisma";
import { publishPost } from "../lib/publish";

async function publishDue(): Promise<void> {
  const due = await prisma.post.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: new Date() } },
    orderBy: { scheduledAt: "asc" },
    select: { id: true },
  });

  for (const { id } of due) {
    console.log(`[scheduler] publishing ${id}`);
    try {
      await publishPost(id);
    } catch (error) {
      // publishPost records per-target failures itself; this is for the rest
      // (database down, missing file). Move on to the next post either way.
      console.error(`[scheduler] ${id} failed:`, error);
    }
  }
}

if (process.argv.includes("--once")) {
  publishDue().then(() => process.exit(0));
} else {
  // A pass in flight must finish before the next starts, or a slow LinkedIn
  // upload gets a second attempt while the first is still running.
  let running = false;
  cron.schedule("* * * * *", async () => {
    if (running) return;
    running = true;
    try {
      await publishDue();
    } finally {
      running = false;
    }
  });
  console.log("[scheduler] checking for due posts every minute");
}
