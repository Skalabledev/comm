import { cn } from "@/lib/cn";
import type { PostStatus } from "@/app/generated/prisma/client";

// The small mono caption that labels everything: counts, dates, network names.
// Two tones: subtle for dates and ids, accent for something worth a glance.
const TONES = {
  subtle: "text-subtle",
  accent: "text-accent-tx",
} as const;

export function Meta({
  className,
  tone = "subtle",
  ...props
}: React.ComponentProps<"span"> & { tone?: keyof typeof TONES }) {
  return (
    <span
      className={cn(
        "font-mono text-[10.5px] tracking-[0.14em] uppercase",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}

// A lifecycle state as a dot plus a word, in the state's colour. No pill and no
// tint: the whole system is hairlines and type, and a status is just more type.
const STATUS_TEXT: Record<PostStatus, string> = {
  DRAFT: "text-subtle",
  SCHEDULED: "text-brand",
  POSTED: "text-success",
  FAILED: "text-destructive",
};

const STATUS_DOT: Record<PostStatus, string> = {
  DRAFT: "bg-subtle",
  SCHEDULED: "bg-brand",
  POSTED: "bg-success",
  FAILED: "bg-destructive",
};

export function StatusTag({
  status,
  prefix,
  title,
  className,
}: {
  status: PostStatus | string;
  /** Rendered before the status in the subtle tone, e.g. "Hugo's LinkedIn /". */
  prefix?: string;
  /** Native tooltip -- where a target's error message goes. */
  title?: string;
  className?: string;
}) {
  const known: PostStatus = status in STATUS_TEXT ? (status as PostStatus) : "DRAFT";

  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1.5 font-mono text-[10.5px] font-semibold tracking-[0.14em] whitespace-nowrap uppercase",
        STATUS_TEXT[known],
        className,
      )}
    >
      <span className={cn("size-[6px] shrink-0", STATUS_DOT[known])} aria-hidden />
      {prefix ? <span className="text-subtle">{prefix}</span> : null}
      {status}
    </span>
  );
}
