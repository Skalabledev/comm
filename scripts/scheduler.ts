// Publishes scheduled posts when their time comes, and re-reads LinkedIn
// engagement once an hour. For local development: on the VPS the same two
// things are communication-scheduler.timer calling POST /api/cron/publish-due
// once a minute and communication-metrics.timer calling
// POST /api/cron/refresh-metrics once an hour (see deploy/).
//
//   npx tsx scripts/scheduler.ts            # forever: publish minutely, metrics hourly
//   npx tsx scripts/scheduler.ts --once     # one publish pass, then exit
//   npx tsx scripts/scheduler.ts --metrics  # one metrics pass, then exit
//
// Loads .env like the app does, so DATABASE_URL and the LinkedIn credentials
// come from the same place. Each due post goes through lib/publish.ts, exactly
// as the "Publish now" button does, and each metrics pass through
// lib/monitor.ts, exactly as "Refresh now" does, so the paths cannot drift.

import "dotenv/config";
import cron from "node-cron";
import { refreshLinkedInMetrics } from "../lib/monitor";
import { publishDuePosts } from "../lib/publish";

async function pass(): Promise<void> {
  const published = await publishDuePosts();
  if (published.length > 0) console.log(`[scheduler] published ${published.join(", ")}`);
}

async function metricsPass(): Promise<void> {
  const { refreshed, failed } = await refreshLinkedInMetrics();
  console.log(`[monitor] refreshed ${refreshed.length}, failed ${failed.length}`);
}

if (process.argv.includes("--once")) {
  pass().then(() => process.exit(0));
} else if (process.argv.includes("--metrics")) {
  metricsPass().then(() => process.exit(0));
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
  cron.schedule("0 * * * *", metricsPass);
  console.log("[scheduler] checking for due posts every minute, metrics every hour");
}
