import { Button } from "@/components/ui/button";
import { ButtonAnchor } from "@/components/ui/button-link";
import { Field, Input, Select } from "@/components/ui/field";
import { Meta } from "@/components/ui/meta";
import { Notice } from "@/components/ui/notice";
import {
  PageHeader,
  Panel,
  PanelDescription,
  PanelTitle,
} from "@/components/ui/panel";
import { addLinkedInPage, createAccount, deleteAccount } from "@/lib/actions";
import {
  isLinkedInCommunityManagementApproved,
  listLinkedInPages,
} from "@/lib/linkedin";
import { prisma } from "@/lib/prisma";
import type { Account } from "@/app/generated/prisma/client";

// LinkedIn is not in this list: it connects through OAuth, above the form.
const MANUAL_NETWORKS = [
  { value: "BLUESKY", label: "Bluesky" },
  { value: "MASTODON", label: "Mastodon" },
  { value: "X", label: "X / Twitter" },
];

// What the LinkedIn callback (app/api/auth/linkedin/callback) can send back
// as ?error=. Anything else is LinkedIn's own error code, shown as-is.
const ERRORS: Record<string, string> = {
  invalid_oauth_state:
    "The LinkedIn login expired or was tampered with — please try connecting again.",
  linkedin_connect_failed:
    "LinkedIn connection failed. Check the server logs for details.",
};

type PagePicker = {
  /** One entry per Page not yet added, value = "<sourceAccountId>:<orgId>". */
  options: { value: string; label: string }[];
  /** Members whose Pages could not be listed, by label. */
  failures: string[];
};

/**
 * Asks LinkedIn which Pages each connected member administers. A member
 * whose token predates the Community Management approval gets a 403 from
 * LinkedIn; that is reported per member rather than failing the page, since
 * the fix (reconnect) is theirs to do.
 */
async function loadPagePicker(
  members: Account[],
  existing: Account[],
): Promise<PagePicker> {
  const added = new Set(existing.map((a) => a.authorUrn));
  const picker: PagePicker = { options: [], failures: [] };

  await Promise.all(
    members.map(async (member) => {
      try {
        const pages = await listLinkedInPages(member.accessToken);
        for (const page of pages) {
          if (added.has(`urn:li:organization:${page.id}`)) continue;
          picker.options.push({
            value: `${member.id}:${page.id}`,
            label:
              members.length > 1
                ? `${page.name} — via ${member.label}`
                : page.name,
          });
        }
      } catch (err) {
        console.error(`Listing LinkedIn Pages for ${member.label} failed`, err);
        picker.failures.push(member.label);
      }
    }),
  );

  picker.options.sort((a, b) => a.label.localeCompare(b.label));
  return picker;
}

export default async function AccountsPage({
  searchParams,
}: PageProps<"/accounts">) {
  const params = await searchParams;
  const connected =
    typeof params.connected === "string" ? params.connected : null;
  const error = typeof params.error === "string" ? params.error : null;

  const accounts = await prisma.account.findMany({
    orderBy: { createdAt: "desc" },
  });

  // Personal LinkedIn accounts, whose token a Page can borrow.
  const linkedInMembers = accounts.filter(
    (a) => a.network === "LINKEDIN" && !a.authorUrn,
  );
  const linkedInPages = accounts.filter(
    (a) => a.network === "LINKEDIN" && a.authorUrn,
  );

  // Without the flag the tokens cannot have the listing scope, so don't ask;
  // the panel falls back to typing the organization id.
  const pagePicker =
    linkedInMembers.length > 0 && isLinkedInCommunityManagementApproved()
      ? await loadPagePicker(linkedInMembers, linkedInPages)
      : null;
  const showManualPageForm = !pagePicker || pagePicker.failures.length > 0;

  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        eyebrow={`${accounts.length} connected`}
        title="Accounts"
        description="LinkedIn connects via real OAuth. Bluesky, Mastodon and X don't have their OAuth flows wired up yet — add those manually with a token you generate yourself for now."
      />

      {connected && (
        <Notice tone="success" label="Connected">
          {connected} is connected and ready to publish to.
        </Notice>
      )}
      {error && (
        <Notice tone="error" label="Connection failed">
          {ERRORS[error] ?? `Something went wrong (${error}).`}
        </Notice>
      )}

      <section className="flex flex-col gap-5">
        <h2 className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
          Connected
        </h2>

        {accounts.length === 0 ? (
          <div className="bg-[var(--fill-1)] px-8 py-10 shadow-[inset_0_0_0_1px_var(--border)]">
            <p className="text-[15px] text-muted-foreground">
              No accounts connected yet.
            </p>
          </div>
        ) : (
          <ul className="bg-card shadow-[inset_0_0_0_1px_var(--border)]">
            {accounts.map((account) => (
              <li
                key={account.id}
                className="group relative flex flex-wrap items-center justify-between gap-4 px-6 py-5 transition-colors duration-200 not-last:border-b hover:bg-[var(--fill-1)] sm:px-8"
              >
                <span
                  aria-hidden
                  className="absolute inset-y-0 left-0 w-[2px] origin-top scale-y-0 bg-primary transition-transform duration-[280ms] ease-[var(--ease)] group-hover:scale-y-100"
                />

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="font-heading text-[17px] font-bold tracking-tight">
                      {account.label}
                    </span>
                    <Meta tone="accent">
                      {account.network}
                      {account.authorUrn ? " · Page" : ""}
                    </Meta>
                  </div>
                  <p className="mt-1.5 font-mono text-[11px] tracking-[0.06em] text-subtle">
                    {account.externalId}
                  </p>
                  {account.expiresAt && (
                    <p className="mt-1 font-mono text-[11px] tracking-[0.06em] text-subtle">
                      Token expires {account.expiresAt.toLocaleString()}
                    </p>
                  )}
                </div>

                <form action={deleteAccount}>
                  <input type="hidden" name="id" value={account.id} />
                  <Button type="submit" variant="destructive" size="xs">
                    Remove
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Panel>
        <div className="flex flex-col gap-2.5">
          <PanelTitle>Connect LinkedIn</PanelTitle>
          <PanelDescription>
            Uses LinkedIn&apos;s self-serve &quot;Share on LinkedIn&quot; OAuth
            flow to post to your own personal profile.
          </PanelDescription>
        </div>
        {/* A plain anchor: the OAuth start must be a document navigation, not
            a client-side transition, because it ends on linkedin.com. */}
        <ButtonAnchor href="/api/auth/linkedin/start" className="self-start">
          Connect with LinkedIn
        </ButtonAnchor>
      </Panel>

      {linkedInMembers.length > 0 && (
        <Panel>
          <div className="flex flex-col gap-2.5">
            <PanelTitle>Add LinkedIn Page</PanelTitle>
            <PanelDescription>
              {pagePicker
                ? "Pages the connected accounts administer on LinkedIn. Posts targeted at a Page go out as the Page, using that member's token."
                : "Requires your LinkedIn app to have Community Management API access approved (see LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED in .env) and the connected account below to be an admin of the Page. Until approval lands, publishing with this account will fail with a permission error from LinkedIn."}
            </PanelDescription>
          </div>

          {pagePicker?.failures.map((label) => (
            <Notice key={label} tone="error" label="Couldn't list Pages">
              LinkedIn refused to list the Pages {label} administers. If that
              account was connected before Community Management access was
              approved, reconnect it so the token picks up the new scopes — or
              add the Page by its organization id below.
            </Notice>
          ))}

          {pagePicker && pagePicker.options.length > 0 && (
            <form action={addLinkedInPage} className="flex flex-col gap-7">
              <Field label="Page">
                <Select name="page" required>
                  {pagePicker.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="Label"
                hint="Optional — defaults to the Page's name on LinkedIn."
              >
                <Input name="label" placeholder="e.g. Skalable" />
              </Field>
              <Button type="submit" className="self-start">
                Add Page
              </Button>
            </form>
          )}

          {pagePicker &&
            pagePicker.options.length === 0 &&
            !showManualPageForm && (
              <p className="text-[15px] text-muted-foreground">
                Every Page the connected accounts administer is already added.
              </p>
            )}

          {showManualPageForm && (
            <form action={addLinkedInPage} className="flex flex-col gap-7">
              {pagePicker && pagePicker.options.length > 0 && (
                <h3 className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
                  Or by organization id
                </h3>
              )}
              <Field label="Post using token from">
                <Select name="sourceAccountId" required>
                  {linkedInMembers.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Page label">
                <Input name="label" placeholder="e.g. Skalable" />
              </Field>
              <Field
                label="Organization ID"
                hint="The numeric id in the Page's admin URL, linkedin.com/company/<id>/admin/."
              >
                <Input
                  name="organizationId"
                  required
                  inputMode="numeric"
                  pattern="[0-9]+"
                  placeholder="e.g. 12345678"
                />
              </Field>
              <Button type="submit" className="self-start">
                Add Page
              </Button>
            </form>
          )}
        </Panel>
      )}

      <Panel>
        <form action={createAccount} className="flex flex-col gap-7">
          <div className="flex flex-col gap-2.5">
            <PanelTitle>Add account manually</PanelTitle>
            <PanelDescription>
              For the networks whose OAuth flow isn&apos;t wired up yet.
            </PanelDescription>
          </div>
          <Field label="Network">
            <Select name="network" required>
              {MANUAL_NETWORKS.map((network) => (
                <option key={network.value} value={network.value}>
                  {network.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Label">
            <Input name="label" required placeholder="e.g. Hugo's Bluesky" />
          </Field>
          <Field label="External ID" hint="Handle or account id.">
            <Input
              name="externalId"
              required
              placeholder="e.g. handle.bsky.social"
            />
          </Field>
          <Field label="Instance URL" hint="Mastodon only.">
            <Input name="instanceUrl" placeholder="e.g. https://mastodon.social" />
          </Field>
          <Field label="Access token / app password">
            <Input name="accessToken" required type="password" />
          </Field>
          <Button type="submit" className="self-start">
            Add account
          </Button>
        </form>
      </Panel>
    </div>
  );
}
