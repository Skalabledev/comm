import { cn } from "@/lib/cn";

// Flash messages. A left rail in the tone colour plus a hairline ring -- no
// tinted rounded box.
const TONES = {
  success: {
    rail: "shadow-[inset_2px_0_0_var(--success),inset_0_0_0_1px_var(--border)]",
    label: "text-success",
  },
  error: {
    rail: "shadow-[inset_2px_0_0_var(--destructive),inset_0_0_0_1px_var(--border)]",
    label: "text-destructive",
  },
} as const;

export function Notice({
  tone,
  label,
  children,
  className,
}: {
  tone: keyof typeof TONES;
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex flex-col gap-1.5 bg-[var(--fill-1)] px-5 py-4",
        TONES[tone].rail,
        className,
      )}
    >
      <span
        className={cn(
          "font-mono text-[10.5px] font-semibold tracking-[0.16em] uppercase",
          TONES[tone].label,
        )}
      >
        {label}
      </span>
      <p className="text-[14px] leading-relaxed text-foreground">{children}</p>
    </div>
  );
}
