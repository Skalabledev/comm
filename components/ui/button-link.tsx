import Link from "next/link";

import {
  buttonClasses,
  type ButtonSize,
  type ButtonVariant,
} from "@/components/ui/button";

type Props = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
};

// Internal navigation -- goes through next/link so the client router handles it.
export function ButtonLink({
  variant,
  size,
  className,
  ...props
}: React.ComponentProps<typeof Link> & Props) {
  return <Link className={buttonClasses(variant, size, className)} {...props} />;
}

// External / non-router targets (OAuth start, downloads), which must be a plain
// document navigation.
export function ButtonAnchor({
  variant,
  size,
  className,
  ...props
}: React.ComponentProps<"a"> & Props) {
  return <a className={buttonClasses(variant, size, className)} {...props} />;
}
