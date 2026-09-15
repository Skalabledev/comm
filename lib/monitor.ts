import { prisma } from "@/lib/prisma";
import {
  fetchLinkedInMemberPostAnalytics,
  fetchLinkedInShareStatistics,
  fetchLinkedInSocialCounts,
} from "@/lib/linkedin";

export type MetricsRefreshResult = {
  /** Target ids that got a new snapshot. */
  refreshed: string[];
  /** Target ids whose read failed; the reason is on the target's metricsError. */
  failed: string[];
};

/**
 * Re-reads engagement from LinkedIn for every target that has gone out there,
 * and writes one MetricSnapshot per target that answered. Shared by the
 * "Refresh now" button (lib/actions.ts), the /api/cron/refresh-metrics route
 * and scripts/scheduler.ts.
 *
 * A Page's posts are read in one batch through the organization share
 * statistics (falling back to the bare reaction/comment counts when the
 * token lacks the admin scope); a member's own posts one at a time through
 * the member post analytics. See README, "Monitoring", for which scope
 * unlocks what. A failure is recorded on the target and never thrown: one
 * expired token must not stop the other accounts from being read.
 */
export async function refreshLinkedInMetrics(): Promise<MetricsRefreshResult> {
  const targets = await prisma.postTarget.findMany({
    where: {
      status: "POSTED",
      remotePostId: { not: null },
      account: { network: "LINKEDIN" },
    },
    include: { account: true },
  });

  const result: MetricsRefreshResult = { refreshed: [], failed: [] };
  const now = new Date();

  // Group by account: a Page is one request for all of its posts, and a dead
  // token is one error message rather than one per post.
  const byAccount = new Map<string, typeof targets>();
  for (const target of targets) {
    const list = byAccount.get(target.accountId) ?? [];
    list.push(target);
    byAccount.set(target.accountId, list);
  }

  for (const list of byAccount.values()) {
    const account = list[0].account;

    if (account.expiresAt && account.expiresAt < now) {
      const message = `Token expired ${account.expiresAt.toLocaleDateString()} — reconnect ${account.label} on the Accounts page`;
      for (const target of list) {
        await recordFailure(target.id, message, now);
        result.failed.push(target.id);
      }
      continue;
    }

    if (account.authorUrn) {
      // Page: every post in one call. The call failing fails them all.
      const urns = list.map((t) => t.remotePostId as string);
      try {
        const stats = await readPageCounts(account.accessToken, account.authorUrn, urns);
        for (const target of list) {
          const s = stats.get(target.remotePostId as string);
          await recordSnapshot(target.id, s ?? {}, now);
          result.refreshed.push(target.id);
        }
      } catch (error) {
        const message = describe(error);
        console.error(`[monitor] ${account.label}: share statistics failed`, error);
        for (const target of list) {
          await recordFailure(target.id, message, now);
          result.failed.push(target.id);
        }
      }
      continue;
    }

    // Member: one post per call, so one post failing is just that post.
    for (const target of list) {
      try {
        const analytics = await fetchLinkedInMemberPostAnalytics(
          account.accessToken,
          target.remotePostId as string,
        );
        await recordSnapshot(target.id, analytics, now);
        result.refreshed.push(target.id);
      } catch (error) {
        console.error(
          `[monitor] ${account.label}: analytics failed for ${target.remotePostId}`,
          error,
        );
        await recordFailure(target.id, describe(error), now);
        result.failed.push(target.id);
      }
    }
  }

  return result;
}

type Counts = {
  impressions?: number;
  uniqueImpressions?: number;
  reactions?: number;
  comments?: number;
  reshares?: number;
  clicks?: number;
};

/**
 * The full statistics need `rw_organization_admin`. A token that only has
 * `r_organization_social` gets a 403 there but can still read the reaction
 * and comment counts, which beats recording nothing; the impressions column
 * simply stays "not reported" for that Page.
 */
async function readPageCounts(
  accessToken: string,
  organizationUrn: string,
  urns: string[],
): Promise<Map<string, Counts>> {
  try {
    return await fetchLinkedInShareStatistics(accessToken, organizationUrn, urns);
  } catch (error) {
    if (!(error instanceof Error) || !/ failed: 403 /.test(error.message)) throw error;
    console.warn(`[monitor] ${organizationUrn}: no admin scope, falling back to social counts`);
    return fetchLinkedInSocialCounts(accessToken, urns);
  }
}

async function recordSnapshot(targetId: string, counts: Counts, at: Date) {
  await prisma.postTarget.update({
    where: { id: targetId },
    data: {
      metricsError: null,
      metricsCheckedAt: at,
      metrics: {
        create: {
          fetchedAt: at,
          impressions: counts.impressions ?? null,
          uniqueImpressions: counts.uniqueImpressions ?? null,
          reactions: counts.reactions ?? null,
          comments: counts.comments ?? null,
          reshares: counts.reshares ?? null,
          clicks: counts.clicks ?? null,
        },
      },
    },
  });
}

async function recordFailure(targetId: string, message: string, at: Date) {
  await prisma.postTarget.update({
    where: { id: targetId },
    data: { metricsError: message, metricsCheckedAt: at },
  });
}

/**
 * LinkedIn's 403 on an analytics endpoint almost always means the scope was
 * never granted -- the app is not approved for the Community Management API,
 * or it is but the account was connected before the flag was flipped. Say so,
 * because the raw body ("Not enough permissions to access: ...") does not.
 */
function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : "Unknown error";
  if (/ failed: 403 /.test(message)) {
    return `${message} — reading metrics needs the Community Management API scopes; see README, "Monitoring"`;
  }
  return message;
}
