import { cn } from "@/lib/cn";

// Controls hold content, so they use the body face at 15px -- not the mono
// chrome face. Their edge is an inset ring that thickens to violet on focus.
// cn() joins rather than merges, so padding lives only in CONTROL_BOX and is
// never restated by a caller -- FileInput needs a shorter box and so takes its
// own.
const CONTROL =
  "h-auto w-full min-w-0 rounded-none border-none bg-[var(--fill-2)] text-[15px] text-foreground shadow-[inset_0_0_0_1px_var(--input)] transition-[box-shadow,background-color] outline-none placeholder:text-muted-foreground focus-visible:bg-[var(--fill-3)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--primary)_45%,transparent)] disabled:pointer-events-none disabled:opacity-50 aria-invalid:shadow-[inset_0_0_0_1px_var(--destructive)]";

const CONTROL_BOX = "px-3.5 py-[13px]";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return <input className={cn(CONTROL, CONTROL_BOX, className)} {...props} />;
}

export function Textarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(CONTROL, CONTROL_BOX, "resize-y leading-[1.55]", className)}
      {...props}
    />
  );
}

export function Select({
  className,
  ...props
}: React.ComponentProps<"select">) {
  return (
    <select
      className={cn(CONTROL, CONTROL_BOX, "appearance-none", className)}
      {...props}
    />
  );
}

export function FileInput({
  className,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <input
      type="file"
      className={cn(
        CONTROL,
        "px-3.5 py-2.5 file:mr-3 file:cursor-pointer file:rounded-none file:border-0 file:bg-[var(--fill-3)] file:px-3 file:py-1.5 file:font-mono file:text-[11px] file:tracking-[0.08em] file:text-foreground file:uppercase",
        className,
      )}
      {...props}
    />
  );
}

// The label above a control. Mono, uppercase, widely tracked -- it is chrome.
export function FieldLabel({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase",
        className,
      )}
      {...props}
    />
  );
}

export function FieldHint({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span className={cn("text-[13px] text-muted-foreground", className)} {...props} />
  );
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-2", className)}>
      <FieldLabel>{label}</FieldLabel>
      {children}
      {hint ? <FieldHint>{hint}</FieldHint> : null}
    </label>
  );
}
