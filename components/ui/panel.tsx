import { cn } from "@/lib/cn";

// A surface. Edge is a hairline ring, never a border and never a drop shadow,
// and one --card-spacing variable drives both padding and internal gap.
export function Panel({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="panel"
      className={cn(
        "flex flex-col gap-(--card-spacing) bg-card p-(--card-spacing) text-card-foreground ring-1 ring-foreground/5",
        size === "sm" ? "[--card-spacing:--spacing(5)]" : "[--card-spacing:--spacing(7)]",
        className,
      )}
      {...props}
    />
  );
}

export function PanelTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      className={cn(
        "font-heading text-base font-semibold tracking-wider uppercase",
        className,
      )}
      {...props}
    />
  );
}

export function PanelDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      className={cn("text-[14px] leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  );
}

// Page title + optional action, with the mono eyebrow above it.
export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-5 border-b pb-7">
      <div className="min-w-0">
        <p className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
          {eyebrow}
        </p>
        <h1 className="mt-3 font-heading text-[clamp(1.875rem,4.2vw,2.75rem)] leading-[1.02] font-bold tracking-tight">
          {title}
        </h1>
        {description ? (
          <p className="mt-3 max-w-[62ch] text-[15px] text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action}
    </div>
  );
}
