import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { Bricolage_Grotesque, Geist_Mono, Instrument_Sans } from "next/font/google";

import { Brand } from "@/components/brand/logo";
import { ThemeScript } from "@/components/layout/theme-script";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";
import { logout } from "@/lib/auth-actions";
import { cn } from "@/lib/cn";
import "./globals.css";

// Three faces, three jobs: display for headings, body for prose, mono for every
// piece of chrome. globals.css maps these variable names onto --font-heading,
// --font-sans and --font-mono.
const heading = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-heading-src",
});

const sans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-sans-src",
});

const mono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
});

export const metadata: Metadata = {
  title: {
    default: "Communication · Skalable",
    template: "%s · Communication",
  },
  description: "Compose and schedule posts across your social accounts",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0B1120" },
    { media: "(prefers-color-scheme: light)", color: "#F8F6F2" },
  ],
};

const NAV = [
  { href: "/", label: "Posts" },
  { href: "/compose", label: "Compose" },
  { href: "/monitor", label: "Monitor" },
  { href: "/accounts", label: "Accounts" },
];

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Drives the header only. proxy.ts is what actually enforces access; this
  // just avoids showing navigation and a sign-out button on the login page.
  // A portal-only visitor has no comm_session, so they see the bare header --
  // the pages themselves are still reachable, the proxy let them through.
  const store = await cookies();
  const session = verifySessionToken(store.get(SESSION_COOKIE)?.value);

  return (
    <html
      lang="en"
      className={cn(
        "h-full antialiased",
        heading.variable,
        sans.variable,
        mono.variable,
      )}
      suppressHydrationWarning
    >
      <head>
        <ThemeScript />
      </head>
      <body className="flex min-h-full flex-col bg-background font-sans text-foreground">
        <a
          href="#content"
          className="sr-only bg-primary text-primary-foreground focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-100 focus:px-4 focus:py-2"
        >
          Skip to content
        </a>

        <header
          className="sticky top-0 z-50 border-b backdrop-blur-[14px]"
          style={{
            background:
              "linear-gradient(180deg, color-mix(in oklab, var(--background) 92%, transparent), color-mix(in oklab, var(--background) 66%, transparent))",
          }}
        >
          <div className="mx-auto flex h-[68px] w-full max-w-[1180px] items-center gap-8 px-5">
            <Link href="/" className="text-foreground">
              <Brand suffix="Comms" />
            </Link>

            {session ? (
              <>
                <nav className="hidden items-center gap-7 sm:flex">
                  {NAV.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="font-mono text-[12px] tracking-[0.1em] text-muted-foreground uppercase transition-colors duration-150 hover:text-accent-tx"
                    >
                      {item.label}
                    </Link>
                  ))}
                </nav>

                <div className="ml-auto flex items-center gap-4">
                  <span className="hidden font-mono text-[10.5px] tracking-[0.14em] text-subtle uppercase md:inline">
                    {session.user}
                  </span>
                  <ThemeToggle />
                  <form action={logout}>
                    {/* Reads as chrome, not as a control, so it wears the nav
                        link's type rather than the Button's. */}
                    <button
                      type="submit"
                      className="cursor-pointer bg-transparent p-0 font-mono text-[12px] tracking-[0.1em] text-muted-foreground uppercase transition-colors duration-150 hover:text-accent-tx"
                    >
                      Sign out
                    </button>
                  </form>
                </div>
              </>
            ) : (
              <div className="ml-auto">
                <ThemeToggle />
              </div>
            )}
          </div>

          {/* The same links, as a row under the brand, where the inline nav
              does not fit. */}
          {session ? (
            <nav className="flex gap-6 border-t px-5 py-2.5 sm:hidden">
              {NAV.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="font-mono text-[12px] tracking-[0.1em] text-muted-foreground uppercase hover:text-accent-tx"
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          ) : null}
        </header>

        <main
          id="content"
          className="mx-auto w-full max-w-[1180px] flex-1 px-5 py-[clamp(2.5rem,5vw,4.5rem)]"
        >
          {children}
        </main>

        <footer className="border-t">
          <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-center justify-between gap-4 px-5 py-8">
            <span className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
              On forme. Vous scalez.
            </span>
            <span className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
              Montpellier · France · {new Date().getFullYear()}
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
}
