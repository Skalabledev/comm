"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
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
 */
export async function addLinkedInPage(formData: FormData) {
  const sourceAccountId = formData.get("sourceAccountId");
  const organizationId = formData.get("organizationId");
  const label = formData.get("label");

  if (
    typeof sourceAccountId !== "string" ||
    typeof organizationId !== "string" ||
    typeof label !== "string" ||
    !sourceAccountId ||
    !organizationId ||
    !label
  ) {
    throw new Error("Missing required LinkedIn Page fields");
  }

  const source = await prisma.account.findUniqueOrThrow({
    where: { id: sourceAccountId },
  });

  await prisma.account.create({
    data: {
      network: "LINKEDIN",
      label,
      externalId: organizationId,
      authorUrn: `urn:li:organization:${organizationId}`,
      accessToken: source.accessToken,
      refreshToken: source.refreshToken,
      expiresAt: source.expiresAt,
    },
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
