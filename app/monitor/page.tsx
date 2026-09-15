import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Meta } from "@/components/ui/meta";
import { PageHeader } from "@/components/ui/panel";
import { cn } from "@/lib/cn";
import { refreshMetricsNow } from "@/lib/actions";
import { linkedInPostUrl } from "@/lib/linkedin";
import { prisma } from "@/lib/prisma";
import type { MetricSnapshot } from "@/app/generated/prisma/client";

// Reads the database on every request; there is nothing to cache.
export const dynamic = "force-dynamic";

// The counts a snapshot can carry, in the order they are shown. Every one is
// nullable on the snapshot: which ones LinkedIn reports depends on whether the
// account is a member or a Page (lib/monitor.ts), and "not reported" renders
// as a dash rather than a zero.
const METRICS = [
  { key: "impressions", label: "Impressions" },
  { key: "uniqueImpressions", label: "Reached" },
  { key: "reactions", label: "Reactions" },
  { key: "comments", label: "Comments" },
  { key: "reshares", label: "Reshares" },
  { key: "clicks", label: "Clicks" },
] as const satisfies readonly { key: keyof MetricSnapshot; label: string }[];

type MetricKey = (typeof METRICS)[number]["key"];

// 1,284 up to 9,999, then 12.9K, 1.2M: the row has six of these side by side.
const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const full = new Intl.NumberFormat("en");

function formatCount(n: number): string {
  return n < 10_000 ? full.format(n) : compact.format(n);
}

export default async function MonitorPage() {
  // Every target that has gone out to LinkedIn, with its two newest readings:
  // the latest is what is shown, the one before gives the movement.
  const targets = await prisma.postTarget.findMany({
    where: {
      status: "POSTED",
      remotePostId: { not: null },
      account: { network: "LINKEDIN" },
    },
    include: {
      account: true,
      post: true,
      metrics: { orderBy: { fetchedAt: "desc" }, take: 2 },
    },
    orderBy: { sentAt: "desc" },
  });

  // Totals across the latest snapshots. A metric nobody reports stays null so
  // the tile can say so instead of showing a misleading 0.
  const totals: Partial<Record<MetricKey, number>> = {};
  const movement: Partial<Record<MetricKey, number>> = {};
  let lastChecked: Date | null = null;
  for (const target of targets) {
    const [latest, previous] = target.metrics;
    if (target.metricsCheckedAt && (!lastChecked || target.metricsCheckedAt > lastChecked)) {
      lastChecked = target.metricsCheckedAt;
    }
    if (!latest) continue;
    for (const { key } of METRICS) {
      const value = latest[key];
      if (value === null) continue;
      totals[key] = (totals[key] ?? 0) + value;
      const before = previous?.[key];
      if (before !== null && before !== undefined) {
        movement[key] = (movement[key] ?? 0) + (value - before);
      }
    }
  }

  const failing = targets.filter((t) => t.metricsError).length;

  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        eyebrow={`${targets.length} on LinkedIn${lastChecked ? ` · checked ${lastChecked.toLocaleString()}` : ""}`}
        title="Monitor"
        description="How every post that went to LinkedIn is doing. Re-read from LinkedIn once an hour; the button asks now."
        action={
          targets.length > 0 ? (
            <form action={refreshMetricsNow}>
              <Button type="submit" variant="ghost">
                Refresh now
              </Button>
            </form>
          ) : undefined
        }
      />

      {targets.length === 0 ? (
        <div className="flex flex-col items-start gap-5 bg-[var(--fill-1)] px-8 py-14 shadow-[inset_0_0_0_1px_var(--border)]">
          <Meta>Nothing to watch yet</Meta>
          <p className="max-w-[46ch] text-[15px] text-muted-foreground">
            Once a post has gone out to a LinkedIn account it shows up here with
            its reactions, comments and impressions.
          </p>
        </div>
      ) : (
        <>
          {/* Totals: one tile per metric, hairlines between. */}
          <dl className="grid grid-cols-2 bg-card shadow-[inset_0_0_0_1px_var(--border)] sm:grid-cols-3 lg:grid-cols-6">
            {METRICS.map(({ key, label }) => {
              const total = totals[key];
              const delta = movement[key];
              return (
                <div
                  key={key}
                  className="flex flex-col gap-3 px-6 py-6 shadow-[inset_-1px_-1px_0_var(--border)]"
                >
                  <dt className="font-mono text-[10.5px] tracking-[0.14em] text-subtle uppercase">
                    {label}
                  </dt>
                  <dd className="flex flex-col gap-1">
                    <span
                      className={cn(
                        "font-heading text-[28px] leading-none font-bold tracking-tight",
                        total === undefined && "text-subtle",
                      )}
                      title={total === undefined ? "Not reported for these accounts" : full.format(total)}
                    >
                      {total === undefined ? "—" : formatCount(total)}
                    </span>
                    <Delta value={delta} />
                  </dd>
                </div>
              );
            })}
          </dl>

          {failing > 0 && (
            <p className="text-[14px] text-muted-foreground">
              {failing === 1 ? "One post" : `${failing} posts`} could not be read
              on the last pass — the reason is under each one.
            </p>
          )}

          <ul className="bg-card shadow-[inset_0_0_0_1px_var(--border)]">
            {targets.map((target) => {
              const [latest, previous] = target.metrics;
              return (
                <li
                  key={target.id}
                  className="group relative flex flex-col gap-4 px-6 py-6 transition-colors duration-200 not-last:border-b hover:bg-[var(--fill-1)] sm:px-8"
                >
                  {/* The violet rail that grows in on hover. */}
                  <span
                    aria-hidden
                    className="absolute inset-y-0 left-0 w-[2px] origin-top scale-y-0 bg-primary transition-transform duration-[280ms] ease-[var(--ease)] group-hover:scale-y-100"
                  />

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <Meta tone="accent">
                      {target.account.label}
                      {target.account.authorUrn ? " · Page" : ""}
                    </Meta>
                    {target.sentAt && <Meta>Posted {target.sentAt.toLocaleString()}</Meta>}
                    <a
                      href={linkedInPostUrl(target.remotePostId as string)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto font-mono text-[10.5px] tracking-[0.14em] text-muted-foreground uppercase underline decoration-primary decoration-2 underline-offset-4 transition-colors hover:text-accent-tx"
                    >
                      Open on LinkedIn
                    </a>
                  </div>

                  <p className="line-clamp-3 max-w-[70ch] whitespace-pre-wrap text-[15px] leading-[1.6] text-foreground">
                    {target.post.content}
                  </p>

                  <dl className="flex flex-wrap gap-x-8 gap-y-3 border-t pt-4">
                    {METRICS.map(({ key, label }) => {
                      const value = latest?.[key] ?? null;
                      const before = previous?.[key] ?? null;
                      return (
                        <div key={key} className="flex flex-col gap-1">
                          <dt className="font-mono text-[10.5px] tracking-[0.14em] text-subtle uppercase">
                            {label}
                          </dt>
                          <dd className="flex items-baseline gap-2">
                            <span
                              className={cn(
                                "font-heading text-[17px] leading-none font-bold tracking-tight",
                                value === null && "text-subtle",
                              )}
                              title={value === null ? "Not reported" : full.format(value)}
                            >
                              {value === null ? "—" : formatCount(value)}
                            </span>
                            <Delta
                              value={value !== null && before !== null ? value - before : undefined}
                            />
                          </dd>
                        </div>
                      );
                    })}
                  </dl>

                  {target.metricsError ? (
                    <p className="font-mono text-[11px] leading-relaxed tracking-[0.04em] text-destructive">
                      {target.metricsError}
                    </p>
                  ) : (
                    <Meta>
                      {latest
                        ? `Read ${latest.fetchedAt.toLocaleString()}`
                        : "Not read yet — next hourly pass, or Refresh now"}
                    </Meta>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      <p className="text-[14px] text-muted-foreground">
        Reading these needs LinkedIn&apos;s Community Management API on the
        connected account — see the README, &quot;Monitoring&quot;. Tokens live
        on the{" "}
        <Link
          href="/accounts"
          className="text-foreground underline decoration-primary decoration-2 underline-offset-4 transition-colors hover:text-accent-tx"
        >
          Accounts
        </Link>{" "}
        page.
      </p>
    </div>
  );
}

// Movement since the previous reading. Up is good for every count here, so a
// rise is the success tone; a drop (a deleted comment, a retracted reaction)
// is just muted -- it is information, not an alarm. Nothing at all when there
// is no previous reading to compare with, and a quiet "no change" for 0.
function Delta({ value }: { value: number | undefined }) {
  if (value === undefined) return null;
  return (
    <span
      className={cn(
        "font-mono text-[10.5px] tracking-[0.08em]",
        value > 0 ? "text-success" : "text-subtle",
      )}
    >
      {value > 0 ? `+${full.format(value)}` : value < 0 ? full.format(value) : "±0"}
    </span>
  );
}
