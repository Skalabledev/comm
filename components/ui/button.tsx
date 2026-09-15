import { cn } from "@/lib/cn";

// Ported from skalable-web-centdeux/src/components/ui/button.tsx, minus the
// base-ui/cva dependencies. Chrome text is mono, widely tracked; sizing is
// padding-based with h-auto; edges are rings, never borders.
//
// cn() joins, it does not merge (no tailwind-merge here), so no two of the
// three groups below may set the same property: BASE owns layout and motion,
// VARIANTS own colour and edge, SIZES own font-size and padding. The `link`
// variant has no box at all, so it takes LINK_SIZES instead.
const BASE =
  "group/button inline-flex shrink-0 items-center justify-center gap-[9px] rounded-none bg-clip-padding font-mono font-medium tracking-[0.04em] whitespace-nowrap transition-[transform,box-shadow,background-color,opacity] duration-200 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/30 active:translate-y-px disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0";

const VARIANTS = {
  default:
    "bg-primary text-primary-foreground shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_35%,white)] hover:shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_55%,white)] active:opacity-85",
  ghost:
    "bg-[var(--fill-1)] text-foreground shadow-[inset_0_0_0_1px_var(--input)] hover:bg-[var(--fill-3)] hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--primary)_45%,transparent)]",
  destructive:
    "bg-transparent text-destructive shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--destructive)_30%,transparent)] hover:bg-destructive/10 hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--destructive)_60%,transparent)] focus-visible:ring-destructive/30",
  link: "bg-transparent text-muted-foreground shadow-none hover:text-accent-tx",
} as const;

const SIZES = {
  default: "h-auto px-[22px] py-[14px] text-[13px]",
  lg: "h-auto px-[26px] py-4 text-[13.5px]",
  sm: "h-auto px-4 py-2.5 text-[12px]",
  xs: "h-auto px-3 py-1.5 text-[11px]",
} as const;

// Same type scale, no box.
const LINK_SIZES = {
  default: "p-0 text-[13px]",
  lg: "p-0 text-[13.5px]",
  sm: "p-0 text-[12px]",
  xs: "p-0 text-[11px]",
} as const;

export type ButtonVariant = keyof typeof VARIANTS;
export type ButtonSize = keyof typeof SIZES;

export function buttonClasses(
  variant: ButtonVariant = "default",
  size: ButtonSize = "default",
  className?: string,
) {
  const sizes = variant === "link" ? LINK_SIZES : SIZES;
  return cn(BASE, VARIANTS[variant], sizes[size], className);
}

export function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<"button"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return (
    <button
      data-slot="button"
      className={buttonClasses(variant, size, className)}
      {...props}
    />
  );
}
