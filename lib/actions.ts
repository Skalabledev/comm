"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { listLinkedInPages } from "@/lib/linkedin";
import { prisma } from "@/lib/prisma";
import { refreshLinkedInMetrics } from "@/lib/monitor";
import { publishPost } from "@/lib/publish";
import { saveUpload } from "@/lib/uploads";
import type { Network } from "@/app/generated/prisma/client";

// --- accounts ---------------------------------------------------------------

/** Manual entry, for the networks whose OAuth flow is not wired up yet. */
export async function createAccount(formData: FormData) {
  const network = formData.get("network");
  const label = formData.get("label");
  const externalId = formData.get("externalId");
  const instanceUrl = formData.get("instanceUrl");
  const accessToken = formData.get("accessToken");

  if (
    typeof network !== "string" ||
    typeof label !== "string" ||
    typeof externalId !== "string" ||
    typeof accessToken !== "string" ||
    !label ||
    !externalId ||
    !accessToken
  ) {
    throw new Error("Missing required account fields");
  }

  await prisma.account.create({
    data: {
      network: network as Network,
      label,
      externalId,
      instanceUrl: typeof instanceUrl === "string" && instanceUrl ? instanceUrl : null,
      accessToken,
    },
  });

  revalidatePath("/accounts");
}

/**
 * A LinkedIn Page is not a separate login: it is the same member token used
 * with an organization urn as the author. So a Page account borrows the token
 * of a connected personal account, and only differs in `authorUrn`.
 *
 * The form on /accounts submits either `page` ("<sourceAccountId>:<orgId>",
 * from the picker fed by listLinkedInPages) or, when the picker could not
 * load, `sourceAccountId` and `organizationId` typed by hand.
 */
export async function addLinkedInPage(formData: FormData) {
  const page = formData.get("page");
  const label = formData.get("label");

  let sourceAccountId: string;
  let organizationId: string;
  if (typeof page === "string" && page) {
    [sourceAccountId, organizationId] = page.split(":", 2);
  } else {
    const source = formData.get("sourceAccountId");
    const org = formData.get("organizationId");
    if (typeof source !== "string" || typeof org !== "string") {
      throw new Error("Missing required LinkedIn Page fields");
    }
    sourceAccountId = source;
    organizationId = org.trim();
  }
  if (!sourceAccountId || !/^\d+$/.test(organizationId)) {
    throw new Error("Missing required LinkedIn Page fields");
  }

  const source = await prisma.account.findUniqueOrThrow({
    where: { id: sourceAccountId },
  });

  // The label defaults to the Page's name on LinkedIn. Looking it up here
  // rather than trusting a hidden field also confirms the member still
  // administers that Page; a manual entry without the scope just falls back.
  let resolvedLabel = typeof label === "string" ? label.trim() : "";
  if (!resolvedLabel) {
    const pages = await listLinkedInPages(source.accessToken).catch(() => []);
    resolvedLabel =
      pages.find((p) => p.id === organizationId)?.name ??
      `LinkedIn Page ${organizationId}`;
  }

  // (network, externalId) is unique: re-adding a Page refreshes its borrowed
  // token (e.g. after the member reconnected) rather than failing.
  const data = {
    label: resolvedLabel,
    authorUrn: `urn:li:organization:${organizationId}`,
    accessToken: source.accessToken,
    refreshToken: source.refreshToken,
    expiresAt: source.expiresAt,
  };
  await prisma.account.upsert({
    where: {
      network_externalId: { network: "LINKEDIN", externalId: organizationId },
    },
    create: { network: "LINKEDIN", externalId: organizationId, ...data },
    update: data,
  });

  revalidatePath("/accounts");
}

export async function deleteAccount(formData: FormData) {
  const id = formData.get("id");
  if (typeof id !== "string" || !id) return;

  await prisma.account.delete({ where: { id } });
  revalidatePath("/accounts");
}

// --- posts ------------------------------------------------------------------

export async function createPost(formData: FormData) {
  const content = formData.get("content");
  const scheduledAtRaw = formData.get("scheduledAt");
  const accountIds = formData
    .getAll("accountIds")
    .filter((v): v is string => typeof v === "string");
  const media = formData.get("media");

  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Post content is required");
  }
  if (accountIds.length === 0) {
    throw new Error("Select at least one target account");
  }

  const scheduledAt =
    typeof scheduledAtRaw === "string" && scheduledAtRaw
      ? new Date(scheduledAtRaw)
      : null;

  // An empty <input type="file"> still submits a File, of size 0.
  const upload =
    media instanceof File && media.size > 0 ? await saveUpload(media) : null;

  await prisma.post.create({
    data: {
      content,
      scheduledAt,
      ...upload,
      status: scheduledAt ? "SCHEDULED" : "DRAFT",
      targets: {
        create: accountIds.map((accountId) => ({
          accountId,
          status: scheduledAt ? "SCHEDULED" : "DRAFT",
        })),
      },
    },
  });

  revalidatePath("/");
  redirect("/");
}

export async function publishPostNow(formData: FormData) {
  const postId = formData.get("postId");
  if (typeof postId !== "string" || !postId) throw new Error("Missing postId");

  await publishPost(postId);
  revalidatePath("/");
}

// --- monitoring -------------------------------------------------------------

/** The "Refresh now" button on /monitor: same pass as the hourly cron. */
export async function refreshMetricsNow() {
  await refreshLinkedInMetrics();
  revalidatePath("/monitor");
}
