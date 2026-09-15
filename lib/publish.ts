import { readFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import {
  publishToLinkedIn,
  uploadLinkedInMedia,
  type LinkedInMedia,
} from "@/lib/linkedin";

/**
 * Pushes a post to every target that has not already gone out. Each target is
 * its own attempt: one network failing must not stop the others, and a retry
 * ("Publish now" again) skips the ones that succeeded.
 *
 * Shared by the publishPostNow action and scripts/scheduler.ts.
 */
export async function publishPost(postId: string): Promise<void> {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    include: { targets: { include: { account: true } } },
  });

  for (const target of post.targets) {
    if (target.status === "POSTED") continue;

    try {
      if (target.account.network === "LINKEDIN") {
        // A Page account carries its organization urn; a personal one posts
        // as the member the token belongs to.
        const author =
          target.account.authorUrn ?? `urn:li:person:${target.account.externalId}`;

        let media: LinkedInMedia | undefined;
        if (post.mediaUrl) {
          const file = path.join(process.cwd(), "public", post.mediaUrl);
          const bytes = await readFile(file);
          media = await uploadLinkedInMedia(
            target.account.accessToken,
            author,
            bytes,
            post.mediaMimeType ?? "application/octet-stream",
          );
        }

        const { remotePostId } = await publishToLinkedIn(
          target.account.accessToken,
          author,
          post.content,
          media,
        );

        await prisma.postTarget.update({
          where: { id: target.id },
          data: {
            status: "POSTED",
            remotePostId,
            errorMessage: null,
            sentAt: new Date(),
          },
        });
      } else {
        await prisma.postTarget.update({
          where: { id: target.id },
          data: {
            status: "FAILED",
            errorMessage: `Publishing to ${target.account.network} isn't implemented yet`,
          },
        });
      }
    } catch (error) {
      console.error(
        `Publish failed for post ${post.id} -> account ${target.account.label} (${target.account.network})`,
        error,
      );
      await prisma.postTarget.update({
        where: { id: target.id },
        data: {
          status: "FAILED",
          errorMessage: error instanceof Error ? error.message : "Unknown error",
        },
      });
    }
  }

  // Roll the targets up into the post's own status: all out => POSTED, any
  // failure => FAILED, otherwise leave it as it was (a partial success on a
  // scheduled post stays SCHEDULED so the scheduler picks it up again).
  const targets = await prisma.postTarget.findMany({ where: { postId } });
  const allPosted = targets.every((t) => t.status === "POSTED");
  const anyFailed = targets.some((t) => t.status === "FAILED");

  await prisma.post.update({
    where: { id: postId },
    data: { status: allPosted ? "POSTED" : anyFailed ? "FAILED" : post.status },
  });
}

/**
 * Publishes every SCHEDULED post whose time has come, oldest first, and
 * returns their ids. Called by the /api/cron/publish-due route (which the
 * systemd timer hits on the VPS) and by scripts/scheduler.ts locally.
 *
 * A post whose targets all fail flips to FAILED and drops out of this query,
 * so a broken token does not get retried every minute forever; "Publish now"
 * on the list is the manual retry.
 */
export async function publishDuePosts(now = new Date()): Promise<string[]> {
  const due = await prisma.post.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: now } },
    orderBy: { scheduledAt: "asc" },
    select: { id: true },
  });

  const published: string[] = [];
  for (const { id } of due) {
    try {
      await publishPost(id);
      published.push(id);
    } catch (error) {
      // publishPost records per-target failures itself; this is for the rest
      // (database down, missing file). Move on to the next post either way.
      console.error(`[scheduler] ${id} failed:`, error);
    }
  }
  return published;
}
