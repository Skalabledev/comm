// LinkedIn: the OAuth dance (used by app/api/auth/linkedin/*) and the
// publishing calls (used by lib/publish.ts). No SDK -- the surface this app
// needs is four endpoints, and a dependency would only hide which version of
// the REST API is being spoken.

type LinkedInTokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
};

type LinkedInUserInfo = {
  /** The member id -- what `urn:li:person:<sub>` is built from. */
  sub: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
  email?: string;
};

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

// --- OAuth ------------------------------------------------------------------

/**
 * The "Sign In with LinkedIn using OpenID Connect" + "Share on LinkedIn"
 * products, which are self-serve. `w_organization_social` (posting as a Page)
 * needs the Community Management API, which LinkedIn has to approve; asking
 * for it before that lands makes the whole consent screen fail, so it is
 * gated behind an explicit flag.
 */
export function getLinkedInAuthorizationUrl(state: string): string {
  const orgScope =
    process.env.LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED === "true"
      ? " w_organization_social"
      : "";

  const params = new URLSearchParams({
    response_type: "code",
    client_id: requireEnv("LINKEDIN_CLIENT_ID"),
    redirect_uri: requireEnv("LINKEDIN_REDIRECT_URI"),
    state,
    scope: `openid profile w_member_social${orgScope}`,
  });

  return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
}

export async function exchangeLinkedInCode(
  code: string,
): Promise<LinkedInTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: requireEnv("LINKEDIN_CLIENT_ID"),
    client_secret: requireEnv("LINKEDIN_CLIENT_SECRET"),
    redirect_uri: requireEnv("LINKEDIN_REDIRECT_URI"),
  });

  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!res.ok) {
    throw new Error(
      `LinkedIn token exchange failed: ${res.status} ${await res.text()}`,
    );
  }
  return res.json();
}

export async function getLinkedInUserInfo(
  accessToken: string,
): Promise<LinkedInUserInfo> {
  const res = await fetch("https://api.linkedin.com/v2/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    throw new Error(
      `LinkedIn userinfo fetch failed: ${res.status} ${await res.text()}`,
    );
  }
  return res.json();
}

// --- publishing -------------------------------------------------------------

// The versioned REST API. LinkedIn retires versions roughly a year after
// release; when calls start failing with 426, bump this.
const LINKEDIN_VERSION = "202606";

const REST_HEADERS = {
  "Content-Type": "application/json",
  "X-Restli-Protocol-Version": "2.0.0",
  "LinkedIn-Version": LINKEDIN_VERSION,
} as const;

export type LinkedInMedia = {
  /** urn:li:image:... or urn:li:document:... */
  urn: string;
  category: "image" | "document";
  /** Documents (PDF, DOCX...) render with a title; images do not take one. */
  title?: string;
};

/**
 * Two-step upload: ask for an upload URL owned by `owner`, then PUT the bytes.
 * Images and documents are separate endpoints with the same shape.
 */
export async function uploadLinkedInMedia(
  accessToken: string,
  owner: string,
  bytes: Buffer,
  mimeType: string,
): Promise<LinkedInMedia> {
  const category = mimeType.startsWith("image/") ? "image" : "document";
  const endpoint =
    category === "image"
      ? "https://api.linkedin.com/rest/images"
      : "https://api.linkedin.com/rest/documents";

  const init = await fetch(`${endpoint}?action=initializeUpload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, ...REST_HEADERS },
    body: JSON.stringify({ initializeUploadRequest: { owner } }),
  });
  if (!init.ok) {
    throw new Error(
      `LinkedIn ${category} upload init failed: ${init.status} ${await init.text()}`,
    );
  }

  const { value } = (await init.json()) as {
    value: { uploadUrl: string; image?: string; document?: string };
  };
  const uploadUrl = value.uploadUrl;
  const urn = (value.image ?? value.document) as string;

  const upload = await fetch(uploadUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": mimeType },
    body: new Uint8Array(bytes),
  });
  if (!upload.ok) {
    throw new Error(
      `LinkedIn ${category} upload failed: ${upload.status} ${await upload.text()}`,
    );
  }

  return { urn, category };
}

/**
 * Creates a public post as `author` (a person or organization urn). The new
 * post's id comes back in a header, not the body.
 */
export async function publishToLinkedIn(
  accessToken: string,
  author: string,
  commentary: string,
  media?: LinkedInMedia,
): Promise<{ remotePostId: string }> {
  const res = await fetch("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, ...REST_HEADERS },
    body: JSON.stringify({
      author,
      commentary,
      visibility: "PUBLIC",
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
      ...(media && {
        content: {
          media: {
            id: media.urn,
            ...(media.title && { title: media.title }),
          },
        },
      }),
    }),
  });

  if (!res.ok) {
    throw new Error(`LinkedIn publish failed: ${res.status} ${await res.text()}`);
  }

  const remotePostId =
    res.headers.get("x-restli-id") ?? res.headers.get("x-linkedin-id");
  if (!remotePostId) {
    throw new Error("LinkedIn publish succeeded but no post id was returned");
  }

  return { remotePostId };
}
