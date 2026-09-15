import { cn } from "@/lib/cn";

// Four ascending bars -- a bar chart scaling up, which is the product name.
// The first three are brand blue; the leading bar is primary violet and glows.
export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      className={cn("flex h-[26px] items-end gap-[3px]", className)}
      aria-hidden
    >
      <span className="block h-[36%] w-[5px] rounded-[1.5px] bg-brand" />
      <span className="block h-[58%] w-[5px] rounded-[1.5px] bg-brand" />
      <span className="block h-[78%] w-[5px] rounded-[1.5px] bg-brand" />
      <span className="block h-full w-[5px] rounded-[1.5px] bg-primary shadow-[0_0_12px_color-mix(in_oklab,var(--primary)_70%,transparent)]" />
    </span>
  );
}

export function Brand({
  className,
  suffix,
}: {
  className?: string;
  suffix?: string;
}) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="font-heading text-[19px] font-bold tracking-tight">
        Skalable
      </span>
      {suffix ? (
        <span className="font-mono text-[11px] tracking-[0.14em] text-subtle uppercase">
          {suffix}
        </span>
      ) : null}
    </span>
  );
}
