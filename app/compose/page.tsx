import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import {
  Field,
  FieldHint,
  FileInput,
  Input,
  Textarea,
} from "@/components/ui/field";
import { Meta } from "@/components/ui/meta";
import { PageHeader, Panel } from "@/components/ui/panel";
import { createPost } from "@/lib/actions";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function ComposePage() {
  const accounts = await prisma.account.findMany({
    orderBy: { createdAt: "desc" },
  });

  if (accounts.length === 0) {
    return (
      <div className="flex flex-col gap-10">
        <PageHeader eyebrow="New post" title="Compose" />
        <div className="flex flex-col items-start gap-5 bg-[var(--fill-1)] px-8 py-14 shadow-[inset_0_0_0_1px_var(--border)]">
          <Meta>No destinations</Meta>
          <p className="max-w-[46ch] text-[15px] text-muted-foreground">
            Connect at least one account before composing — a post needs
            somewhere to go.
          </p>
          <ButtonLink href="/accounts" variant="ghost" size="sm">
            Add an account
          </ButtonLink>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        eyebrow="New post"
        title="Compose"
        description="Write once, pick your destinations, then send it now or park it for later."
      />

      <form action={createPost} className="flex flex-col gap-6">
        <Panel>
          <Field label="Content">
            <Textarea
              name="content"
              required
              rows={7}
              placeholder="What do you want to share?"
            />
          </Field>
          <Field label="Attachment" hint="Image, PDF or document. Max 15MB.">
            <FileInput
              name="media"
              accept="image/*,application/pdf,.doc,.docx,.ppt,.pptx"
            />
          </Field>
        </Panel>

        <Panel>
          <fieldset className="flex flex-col gap-4">
            <legend className="font-mono text-[10.5px] tracking-[0.16em] text-subtle uppercase">
              Post to
            </legend>
            <div className="shadow-[inset_0_0_0_1px_var(--border)]">
              {accounts.map((account) => (
                <label
                  key={account.id}
                  className="flex cursor-pointer items-center gap-3.5 px-4 py-3.5 transition-colors not-last:border-b hover:bg-[var(--fill-1)] has-checked:bg-[var(--fill-2)]"
                >
                  {/* A square that fills violet: the system's checkbox, built
                      from the native input so keyboard and form behaviour
                      come for free. */}
                  <input
                    type="checkbox"
                    name="accountIds"
                    value={account.id}
                    className="size-4 shrink-0 appearance-none rounded-none bg-[var(--fill-2)] shadow-[inset_0_0_0_1px_var(--input)] transition-[background-color,box-shadow] checked:bg-primary checked:shadow-[inset_0_0_0_1px_var(--primary)] focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:outline-none"
                  />
                  <span className="text-[15px] text-foreground">
                    {account.label}
                  </span>
                  <Meta className="ml-auto">
                    {account.network}
                    {account.authorUrn ? " · Page" : ""}
                  </Meta>
                </label>
              ))}
            </div>
          </fieldset>

          <Field label="Schedule for" hint="Leave blank to save as a draft.">
            <Input type="datetime-local" name="scheduledAt" />
          </Field>
        </Panel>

        <div className="flex flex-wrap items-center gap-5">
          <Button type="submit">Save post</Button>
          <FieldHint>Nothing is published until you say so.</FieldHint>
        </div>
      </form>
    </div>
  );
}
