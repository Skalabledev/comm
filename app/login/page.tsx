import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";
import { login } from "@/lib/auth-actions";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  invalid: "Incorrect username or password.",
  throttled: "Too many attempts. Wait a few minutes and try again.",
  // proxy.ts lands here with ?error=sso after a portal round trip that did not
  // produce a usable session -- almost always PORTAL_AUTH_SECRET not matching.
  sso: "The portal sign-in was not accepted here. Use this form instead.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const store = await cookies();
  if (verifySessionToken(store.get(SESSION_COOKIE)?.value)) redirect("/");

  const params = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const error = ERRORS[first(params.error) ?? ""];
  const username = first(params.u) ?? "";
  const next = first(params.next) ?? "";

  return (
    <div className="grid-bg relative -my-[clamp(2.5rem,5vw,4.5rem)] flex min-h-[70vh] items-center justify-center py-20">
      <div className="w-full max-w-[420px] bg-card p-8 shadow-[inset_0_0_0_1px_var(--border)] sm:p-10">
        <p className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
          Restricted
        </p>
        <h1 className="mt-3 font-heading text-[2rem] leading-[1.02] font-bold tracking-tight">
          Sign in
        </h1>
        <p className="mt-3 text-[15px] text-muted-foreground">
          This app can publish to your connected accounts.
        </p>

        {error ? (
          <Notice tone="error" label="Rejected" className="mt-7">
            {error}
          </Notice>
        ) : null}

        <form action={login} className="mt-8 flex flex-col gap-6">
          <input type="hidden" name="next" value={next} />
          <Field label="Username">
            <Input
              name="username"
              defaultValue={username}
              autoComplete="username"
              autoFocus
              required
            />
          </Field>
          <Field label="Password">
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
          <Button type="submit" className="mt-1 w-full">
            Sign in
          </Button>
        </form>
      </div>
    </div>
  );
}
