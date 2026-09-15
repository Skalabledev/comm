// LinkedIn: the OAuth dance (used by app/api/auth/linkedin/*), the publishing
// calls (used by lib/publish.ts) and the read-back calls that monitoring uses
// (lib/monitor.ts). No SDK -- the surface this app needs is a handful of
// endpoints, and a dependency would only hide which version of the REST API
// is being spoken.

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

/** The flag that unlocks the Page scopes -- see getLinkedInAuthorizationUrl. */
export function isLinkedInCommunityManagementApproved(): boolean {
  return process.env.LINKEDIN_COMMUNITY_MANAGEMENT_APPROVED === "true";
}

/**
 * The "Sign In with LinkedIn using OpenID Connect" + "Share on LinkedIn"
 * products, which are self-serve. Everything else needs the Community
 * Management API, which LinkedIn has to approve; asking for a scope before
 * that lands makes the whole consent screen fail, so they are gated behind an
 * explicit flag:
 *
 * - `w_organization_social`: posting as a Page.
 * - `r_organization_social`, `rw_organization_admin`: reading a Page's posts
 *   back -- reactions and comments, and the impressions/clicks statistics.
 * - `r_member_postAnalytics`: impressions, reach, reactions, comments and
 *   reshares on the member's own posts.
 */
export function getLinkedInAuthorizationUrl(state: string): string {
  const communityScopes = isLinkedInCommunityManagementApproved()
    ? " w_organization_social r_organization_social rw_organization_admin r_member_postAnalytics"
    : "";

  const params = new URLSearchParams({
    response_type: "code",
    client_id: requireEnv("LINKEDIN_CLIENT_ID"),
    redirect_uri: requireEnv("LINKEDIN_REDIRECT_URI"),
    state,
    scope: `openid profile w_member_social${communityScopes}`,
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

// --- pages ------------------------------------------------------------------

export type LinkedInPage = {
  /** The numeric organization id -- what `urn:li:organization:<id>` is built from. */
  id: string;
  name: string;
  /** The slug in linkedin.com/company/<vanityName>. */
  vanityName?: string;
};

/**
 * The Pages the token's member administers, with their names, for the picker
 * on /accounts. Needs `rw_organization_admin` (or `r_organization_admin`); a
 * token from before the Community Management API was approved gets a 403.
 */
export async function listLinkedInPages(
  accessToken: string,
): Promise<LinkedInPage[]> {
  // `organization~` asks Rest.li to decorate each ACL with the organization
  // it points at, so names come back in the same round trip. Like List(),
  // the projection's parentheses must stay bare.
  const data = await linkedInGet<{
    elements: {
      organization: string;
      "organization~"?: { localizedName?: string; vanityName?: string };
    }[];
  }>(
    accessToken,
    "https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&projection=(elements*(organization,organization~(localizedName,vanityName)))",
    "organization ACLs fetch",
  );

  return data.elements.map((acl) => {
    const id = acl.organization.replace("urn:li:organization:", "");
    const org = acl["organization~"];
    return {
      id,
      name: org?.localizedName ?? `LinkedIn Page ${id}`,
      vanityName: org?.vanityName,
    };
  });
}

// --- monitoring -------------------------------------------------------------

/**
 * Where a post lives on linkedin.com. The feed accepts both urn kinds the
 * posts API hands back (urn:li:share:... for text and image posts,
 * urn:li:ugcPost:... for the rest).
 */
export function linkedInPostUrl(postUrn: string): string {
  return `https://www.linkedin.com/feed/update/${encodeURIComponent(postUrn)}/`;
}

/**
 * Rest.li 2.0 list syntax: `List(a,b)` with each member url-encoded, but the
 * parentheses and commas left bare. URLSearchParams would encode those too,
 * which LinkedIn rejects, so the query string is assembled by hand.
 */
function restliList(values: string[]): string {
  return `List(${values.map(encodeURIComponent).join(",")})`;
}

async function linkedInGet<T>(accessToken: string, url: string, what: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, ...REST_HEADERS },
  });
  if (!res.ok) {
    throw new Error(`LinkedIn ${what} failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

export type LinkedInSocialCounts = {
  reactions: number;
  comments: number;
};

/**
 * Reactions and comments, as the feed shows them, for up to a few dozen
 * posts at once. A post nobody has touched comes back with neither summary
 * (or not at all), which reads as 0 of each.
 *
 * Needs `r_organization_social` for a Page's posts. For a member's own posts
 * LinkedIn keeps `r_member_social` for partners, so use
 * fetchLinkedInMemberPostAnalytics instead.
 */
export async function fetchLinkedInSocialCounts(
  accessToken: string,
  postUrns: string[],
): Promise<Map<string, LinkedInSocialCounts>> {
  const data = await linkedInGet<{
    results: Record<
      string,
      {
        likesSummary?: { totalLikes?: number; aggregatedTotalLikes?: number };
        commentsSummary?: { aggregatedTotalComments?: number };
      }
    >;
    errors?: Record<string, { status?: number; message?: string }>;
  }>(
    accessToken,
    `https://api.linkedin.com/rest/socialActions?ids=${restliList(postUrns)}`,
    "social actions fetch",
  );

  const counts = new Map<string, LinkedInSocialCounts>();
  for (const urn of postUrns) {
    const failure = data.errors?.[urn];
    if (failure) {
      throw new Error(
        `LinkedIn social actions fetch failed for ${urn}: ${failure.status ?? "?"} ${failure.message ?? ""}`.trim(),
      );
    }
    const summary = data.results[urn];
    counts.set(urn, {
      reactions:
        summary?.likesSummary?.aggregatedTotalLikes ??
        summary?.likesSummary?.totalLikes ??
        0,
      comments: summary?.commentsSummary?.aggregatedTotalComments ?? 0,
    });
  }
  return counts;
}

const MEMBER_METRICS = {
  IMPRESSION: "impressions",
  MEMBERS_REACHED: "uniqueImpressions",
  REACTION: "reactions",
  COMMENT: "comments",
  RESHARE: "reshares",
} as const;

export type LinkedInMemberPostAnalytics = Partial<
  Record<(typeof MEMBER_METRICS)[keyof typeof MEMBER_METRICS], number>
>;

/**
 * Lifetime counts on one of the member's own posts, through the Member Post
 * Analytics API (`r_member_postAnalytics`). One metric per request is all the
 * endpoint takes, so a post costs five calls; fine at this app's volume.
 */
export async function fetchLinkedInMemberPostAnalytics(
  accessToken: string,
  postUrn: string,
): Promise<LinkedInMemberPostAnalytics> {
  // The entity is a union keyed by urn kind: (share:...) or (ugc:...).
  const kind = postUrn.startsWith("urn:li:ugcPost:") ? "ugc" : "share";
  const entity = `(${kind}:${encodeURIComponent(postUrn)})`;

  const out: LinkedInMemberPostAnalytics = {};
  for (const [queryType, field] of Object.entries(MEMBER_METRICS)) {
    const data = await linkedInGet<{
      elements: { count: number; metricType: string | Record<string, string> }[];
    }>(
      accessToken,
      `https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`,
      `member post analytics (${queryType}) fetch`,
    );
    out[field] = data.elements.reduce((sum, e) => sum + e.count, 0);
  }
  return out;
}

export type LinkedInShareStatistics = {
  impressions: number;
  uniqueImpressions?: number;
  reactions: number;
  comments: number;
  reshares: number;
  clicks: number;
};

/**
 * Lifetime organic statistics for a Page's posts (`rw_organization_admin`),
 * batched by urn kind since shares and ugcPosts are separate parameters.
 * A post with no activity at all is simply missing from the response and
 * means zeros across the board.
 */
export async function fetchLinkedInShareStatistics(
  accessToken: string,
  organizationUrn: string,
  postUrns: string[],
): Promise<Map<string, LinkedInShareStatistics>> {
  const stats = new Map<string, LinkedInShareStatistics>();

  const groups = {
    shares: postUrns.filter((u) => u.startsWith("urn:li:share:")),
    ugcPosts: postUrns.filter((u) => u.startsWith("urn:li:ugcPost:")),
  };

  for (const [param, urns] of Object.entries(groups)) {
    if (urns.length === 0) continue;

    const data = await linkedInGet<{
      elements: {
        share?: string;
        ugcPost?: string;
        totalShareStatistics: {
          impressionCount?: number;
          uniqueImpressionsCount?: number;
          likeCount?: number;
          commentCount?: number;
          shareCount?: number;
          clickCount?: number;
        };
      }[];
    }>(
      accessToken,
      `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(organizationUrn)}&${param}=${restliList(urns)}`,
      "share statistics fetch",
    );

    for (const element of data.elements) {
      const urn = element.share ?? element.ugcPost;
      if (!urn) continue;
      const t = element.totalShareStatistics;
      stats.set(urn, {
        impressions: t.impressionCount ?? 0,
        uniqueImpressions: t.uniqueImpressionsCount,
        reactions: t.likeCount ?? 0,
        comments: t.commentCount ?? 0,
        reshares: t.shareCount ?? 0,
        clicks: t.clickCount ?? 0,
      });
    }
  }

  for (const urn of postUrns) {
    if (!stats.has(urn)) {
      stats.set(urn, { impressions: 0, reactions: 0, comments: 0, reshares: 0, clicks: 0 });
    }
  }
  return stats;
}
