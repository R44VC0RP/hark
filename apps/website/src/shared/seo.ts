export const SITE_URL = "https://hark.fyi";
export const SOCIAL_IMAGE_URL = `${SITE_URL}/ogimage.png`;
export const SOCIAL_IMAGE_WIDTH = 1200;
export const SOCIAL_IMAGE_HEIGHT = 630;
export const SOCIAL_IMAGE_ALT =
  "Hark, the everything app for developer teams: notifications, approvals, Live Activities, on-call and mini apps. hark.fyi";
export const DEMO_POSTER_URL = `${SITE_URL}/notifications-demo-poster.jpg`;
export const DEMO_VIDEO_URL = `${SITE_URL}/notifications-demo.mp4`;

export type SeoPage =
  | "home"
  | "docs"
  | "launched"
  | "privacy"
  | "terms"
  | "dashboard"
  | "cliAuthorize";

export interface PageSeo {
  path: string;
  title: string;
  description: string;
  index: boolean;
  markdownAlternate?: string;
  type?: "website" | "article";
  publishedTime?: string;
  modifiedTime?: string;
}

export const PAGE_SEO: Record<SeoPage, PageSeo> = {
  home: {
    path: "/",
    title: "Hark — The Everything App for Developer Teams",
    description:
      "Webhook notifications, agent approvals, Live Activities, on-call paging and mini apps on your iPhone, for you and your team. Free.",
    index: true,
  },
  docs: {
    path: "/docs",
    title: "Hark API Docs — Notifications, Approvals, and Live Activities",
    description:
      "Use the Hark webhook API and CLI to send iPhone notifications, request approvals or replies, and update Live Activities from agents and automation.",
    index: true,
    markdownAlternate: `${SITE_URL}/docs.md`,
  },
  launched: {
    path: "/a/launched",
    title: "Hark Is Live on the App Store",
    description:
      "Install or update Hark for iPhone from the App Store, with direct support if anything goes wrong.",
    index: true,
    type: "article",
    publishedTime: "2026-08-01T12:00:00-04:00",
    modifiedTime: "2026-08-01T12:00:00-04:00",
  },
  privacy: {
    path: "/privacy",
    title: "Privacy Policy — Hark",
    description:
      "How Hark processes account, webhook, notification, device, interaction, and Live Activity information.",
    index: true,
  },
  terms: {
    path: "/terms",
    title: "Terms of Service — Hark",
    description: "The terms governing Hark webhook notifications and agent interactions.",
    index: true,
  },
  dashboard: {
    path: "/dashboard",
    title: "Dashboard — Hark",
    description: "Manage your private Hark services, devices, activity, and agent connections.",
    index: false,
  },
  cliAuthorize: {
    path: "/cli/authorize",
    title: "Authorize Hark CLI",
    description: "Review and authorize a Hark CLI connection.",
    index: false,
  },
};

export const PUBLIC_SEO_PAGES = ["home", "docs", "launched", "privacy", "terms"] as const;
export const PRIVATE_SEO_PAGES = ["dashboard", "cliAuthorize"] as const;

/** Private client-routed shells that reuse dashboard/index.html; never indexed. */
export const JOIN_SEO: PageSeo = {
  path: "/join",
  title: "Join a team — Hark",
  description: "Accept an invite to a Hark team to share apps and on-call rotations.",
  index: false,
};

export const OAUTH_CONSENT_SEO: PageSeo = {
  path: "/oauth/consent",
  title: "Authorize connection — Hark",
  description: "Review and approve permissions for an application connecting to Hark.",
  index: false,
};

export const UNSUBSCRIBE_SEO: PageSeo = {
  path: "/unsubscribe",
  title: "Email preferences — Hark",
  description: "Manage Hark product update and announcement email preferences.",
  index: false,
};

export function absoluteUrl(path: string): string {
  return path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path}`;
}

export function seoPageForPath(pathname: string): SeoPage | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  for (const [page, seo] of Object.entries(PAGE_SEO) as [SeoPage, PageSeo][]) {
    if (seo.path === normalized) return page;
  }
  return null;
}

const provider = {
  "@type": "Person",
  "@id": `${SITE_URL}/#provider`,
  name: "Ryan Vogel",
  url: "https://github.com/R44VC0RP",
};

/** Factual entities visible on the home page. Avoids ratings, reviews, and unsupported claims. */
export function homeStructuredData(): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@graph": [
      provider,
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: `${SITE_URL}/`,
        name: "Hark",
        description: PAGE_SEO.home.description,
        inLanguage: "en-US",
        publisher: { "@id": `${SITE_URL}/#provider` },
      },
      {
        "@type": ["SoftwareApplication", "MobileApplication"],
        "@id": `${SITE_URL}/#app`,
        name: "Hark",
        alternateName: "Hark for iPhone",
        url: `${SITE_URL}/`,
        description: PAGE_SEO.home.description,
        applicationCategory: "CommunicationApplication",
        operatingSystem: "iOS",
        image: SOCIAL_IMAGE_URL,
        screenshot: DEMO_POSTER_URL,
        downloadUrl: "https://apps.apple.com/us/app/hark-developer-notifications/id6794121509",
        softwareHelp: `${SITE_URL}/docs`,
        provider: { "@id": `${SITE_URL}/#provider` },
        sameAs: ["https://github.com/R44VC0RP/hark", "https://skills.sh/r44vc0rp/hark/hark"],
        featureList: [
          "Webhook to iPhone notifications",
          "Agent approval and text reply requests",
          "Live Activities on the Lock Screen and Dynamic Island",
          "Scoped CLI access tokens",
        ],
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      },
      {
        "@type": "VideoObject",
        "@id": `${SITE_URL}/#demo-video`,
        name: "Hark iPhone notification demo",
        description: "A demonstration of Hark delivering project notifications to an iPhone.",
        thumbnailUrl: DEMO_POSTER_URL,
        uploadDate: "2026-07-23T19:23:02-04:00",
        duration: "PT7.466S",
        contentUrl: DEMO_VIDEO_URL,
      },
      {
        "@type": "WebPage",
        "@id": `${SITE_URL}/#webpage`,
        url: `${SITE_URL}/`,
        name: PAGE_SEO.home.title,
        description: PAGE_SEO.home.description,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        mainEntity: { "@id": `${SITE_URL}/#app` },
        video: { "@id": `${SITE_URL}/#demo-video` },
        inLanguage: "en-US",
      },
    ],
  };
}

export function structuredDataForPage(page: SeoPage): Record<string, unknown> | null {
  if (page === "home") return homeStructuredData();

  const seo = PAGE_SEO[page];
  if (!seo.index) return null;
  const url = absoluteUrl(seo.path);
  const article = seo.type === "article";
  const graph: Record<string, unknown>[] = [];
  if (article) graph.push(provider);
  graph.push(
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: seo.title,
      description: seo.description,
      isPartOf: { "@id": `${SITE_URL}/#website` },
      breadcrumb: { "@id": `${url}#breadcrumb` },
      ...(article ? { mainEntity: { "@id": `${url}#article` } } : {}),
      inLanguage: "en-US",
    },
    {
      "@type": "BreadcrumbList",
      "@id": `${url}#breadcrumb`,
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Hark",
          item: `${SITE_URL}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: seo.title.replace(/\s+[—-]\s+Hark$/, ""),
          item: url,
        },
      ],
    },
  );
  if (article) {
    graph.push({
      "@type": "Article",
      "@id": `${url}#article`,
      headline: seo.title,
      description: seo.description,
      url,
      mainEntityOfPage: { "@id": `${url}#webpage` },
      image: SOCIAL_IMAGE_URL,
      author: { "@id": `${SITE_URL}/#provider` },
      publisher: { "@id": `${SITE_URL}/#provider` },
      datePublished: seo.publishedTime,
      dateModified: seo.modifiedTime ?? seo.publishedTime,
      inLanguage: "en-US",
    });
  }
  return {
    "@context": "https://schema.org",
    "@graph": graph,
  };
}
