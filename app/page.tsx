import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { Meta, StatusTag } from "@/components/ui/meta";
import { PageHeader } from "@/components/ui/panel";
import { publishPostNow } from "@/lib/actions";
import { prisma } from "@/lib/prisma";

// Reads the database on every request; there is nothing to cache.
export const dynamic = "force-dynamic";

export default async function PostsPage() {
  const posts = await prisma.post.findMany({
    orderBy: { createdAt: "desc" },
    include: { targets: { include: { account: true } } },
  });

  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        eyebrow={`${posts.length} ${posts.length === 1 ? "entry" : "entries"}`}
        title="Posts"
        description="Everything drafted, scheduled or already out the door."
        action={<ButtonLink href="/compose">New post</ButtonLink>}
      />

      {posts.length === 0 ? (
        <div className="flex flex-col items-start gap-5 bg-[var(--fill-1)] px-8 py-14 shadow-[inset_0_0_0_1px_var(--border)]">
          <Meta>Nothing here yet</Meta>
          <p className="max-w-[46ch] text-[15px] text-muted-foreground">
            Posts you draft or schedule will appear in this list, newest first.
          </p>
          <ButtonLink href="/compose" variant="ghost" size="sm">
            Compose your first one
          </ButtonLink>
        </div>
      ) : (
        <ul className="bg-card shadow-[inset_0_0_0_1px_var(--border)]">
          {posts.map((post) => (
            <li
              key={post.id}
              className="group relative flex flex-col gap-4 px-6 py-6 transition-colors duration-200 not-last:border-b hover:bg-[var(--fill-1)] sm:px-8"
            >
              {/* The violet rail that grows in on hover. */}
              <span
                aria-hidden
                className="absolute inset-y-0 left-0 w-[2px] origin-top scale-y-0 bg-primary transition-transform duration-[280ms] ease-[var(--ease)] group-hover:scale-y-100"
              />

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <StatusTag status={post.status} />
                {post.scheduledAt ? (
                  <Meta>Scheduled {post.scheduledAt.toLocaleString()}</Meta>
                ) : (
                  <Meta>Created {post.createdAt.toLocaleDateString()}</Meta>
                )}
              </div>

              <p className="max-w-[70ch] whitespace-pre-wrap text-[15px] leading-[1.6] text-foreground">
                {post.content}
              </p>

              {post.mediaUrl && (
                <div>
                  {post.mediaMimeType?.startsWith("image/") ? (
                    <Image
                      src={post.mediaUrl}
                      alt={post.mediaFilename ?? "attachment"}
                      width={320}
                      height={240}
                      className="max-h-60 w-auto object-contain shadow-[inset_0_0_0_1px_var(--border)]"
                    />
                  ) : (
                    <a
                      href={post.mediaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 bg-[var(--fill-2)] px-3 py-2 font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase shadow-[inset_0_0_0_1px_var(--input)] transition-colors hover:text-accent-tx"
                    >
                      {post.mediaFilename ?? "Attachment"}
                    </a>
                  )}
                </div>
              )}

              {post.targets.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t pt-4">
                  {post.targets.map((target) => (
                    <StatusTag
                      key={target.id}
                      status={target.status}
                      prefix={`${target.account.label} /`}
                      title={target.errorMessage ?? undefined}
                    />
                  ))}
                </div>
              )}

              {post.status !== "POSTED" && (
                <form action={publishPostNow}>
                  <input type="hidden" name="postId" value={post.id} />
                  <Button type="submit" variant="ghost" size="sm">
                    Publish now
                  </Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="text-[14px] text-muted-foreground">
        Need somewhere to publish to?{" "}
        <Link
          href="/accounts"
          className="text-foreground underline decoration-primary decoration-2 underline-offset-4 transition-colors hover:text-accent-tx"
        >
          Manage accounts
        </Link>
        .
      </p>
    </div>
  );
}
