"use client";

import { useSyncExternalStore } from "react";

import { cn } from "@/lib/cn";

// The theme lives on <html> as a class (ThemeScript puts it there before first
// paint), which makes it external state rather than React state. Observing it
// instead of mirroring it into useState keeps the button honest even if
// something else flips the class, and avoids a setState-in-effect cascade.
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

const isLight = () => !document.documentElement.classList.contains("dark");

// The server cannot know the viewer's theme. React re-reads the real value
// right after hydration, so this only picks which glyph flashes for one frame.
const isLightOnServer = () => false;

export function ThemeToggle() {
  const light = useSyncExternalStore(subscribe, isLight, isLightOnServer);

  function toggle() {
    const next = !light;
    document.documentElement.classList.toggle("dark", !next);
    try {
      localStorage.setItem("theme", next ? "light" : "dark");
    } catch {
      // Private browsing, or storage disabled. The toggle still works for this
      // page load; it just will not be remembered.
    }
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={light}
      aria-label={light ? "Switch to dark theme" : "Switch to light theme"}
      title={light ? "Dark theme" : "Light theme"}
      onClick={toggle}
      className="inline-flex cursor-pointer bg-transparent p-0"
    >
      <span className="relative block h-7 w-[52px] rounded-full bg-[var(--fill-3)] shadow-[inset_0_0_0_1px_var(--input)] transition-[box-shadow] duration-200 hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--primary)_45%,transparent)]">
        <span
          className={cn(
            "absolute top-[3px] left-[3px] grid size-[22px] place-items-center rounded-full bg-primary text-primary-foreground shadow-[0_4px_12px_-4px_color-mix(in_oklab,var(--primary)_70%,transparent)] transition-transform duration-300 ease-[var(--ease)]",
            light && "translate-x-6",
          )}
        >
          <Glyph light={light} />
        </span>
      </span>
    </button>
  );
}

function Glyph({ light }: { light: boolean }) {
  return light ? (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    </svg>
  );
}
