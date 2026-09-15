// Publishes scheduled posts when their time comes. For local development:
// on the VPS the same thing is communication-scheduler.timer calling
// POST /api/cron/publish-due once a minute (see deploy/).
//
//   npx tsx scripts/scheduler.ts            # every minute, forever
//   npx tsx scripts/scheduler.ts --once     # one pass, then exit
//
// Loads .env like the app does, so DATABASE_URL and the LinkedIn credentials
// come from the same place. Each due post goes through lib/publish.ts, exactly
// as the "Publish now" button does, so the two paths cannot drift.

import "dotenv/config";
import cron from "node-cron";
import { publishDuePosts } from "../lib/publish";

async function pass(): Promise<void> {
  const published = await publishDuePosts();
  if (published.length > 0) console.log(`[scheduler] published ${published.join(", ")}`);
}

if (process.argv.includes("--once")) {
  pass().then(() => process.exit(0));
} else {
  // A pass in flight must finish before the next starts, or a slow LinkedIn
  // upload gets a second attempt while the first is still running.
  let running = false;
  cron.schedule("* * * * *", async () => {
    if (running) return;
    running = true;
    try {
      await pass();
    } finally {
      running = false;
    }
  });
  console.log("[scheduler] checking for due posts every minute");
}
