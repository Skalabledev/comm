// Minimal class joiner. The app has no clsx/tailwind-merge, and it does not need
// them: every class list here is authored by hand, so there are no conflicting
// utilities to merge away -- only conditionals to drop.
export type ClassValue = string | false | null | undefined;

export function cn(...classes: ClassValue[]): string {
  return classes.filter(Boolean).join(" ");
}
