import { useEffect } from "react";
import { useLocation } from "react-router";
import {
  absoluteUrl,
  DEMO_VIDEO_URL,
  JOIN_SEO,
  OAUTH_CONSENT_SEO,
  PAGE_SEO,
  type PageSeo,
  type SeoPage,
  SOCIAL_IMAGE_ALT,
  SOCIAL_IMAGE_HEIGHT,
  SOCIAL_IMAGE_URL,
  SOCIAL_IMAGE_WIDTH,
  seoPageForPath,
  structuredDataForPage,
  UNSUBSCRIBE_SEO,
} from "../../shared/seo";

/** Private pages sharing the dashboard shell; never indexed. */
function dynamicSeo(pathname: string): PageSeo | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalized === "/join" || normalized.startsWith("/join/")) {
    return { ...JOIN_SEO, path: normalized };
  }
  if (normalized === "/oauth/consent") return OAUTH_CONSENT_SEO;
  if (normalized === "/unsubscribe") return UNSUBSCRIBE_SEO;
  if (normalized.startsWith("/dashboard/")) return { ...PAGE_SEO.dashboard, path: normalized };
  return null;
}

function meta(name: string, content: string, property = false): HTMLMetaElement {
  const element = document.createElement("meta");
  element.setAttribute(property ? "property" : "name", name);
  element.content = content;
  element.dataset.seo = "true";
  return element;
}

/** Keeps metadata correct when React Router navigates without a document request. */
export function DocumentMetadata() {
  const { pathname } = useLocation();

  useEffect(() => {
    const page: SeoPage | null = seoPageForPath(pathname);
    const seo = page ? PAGE_SEO[page] : dynamicSeo(pathname);
    if (!seo) return;
    const canonical = absoluteUrl(seo.path);
    const robots = seo.index
      ? "index, follow, max-image-preview:large, max-video-preview:-1"
      : "noindex, nofollow";

    document.head.querySelectorAll("[data-seo]").forEach((element) => {
      element.remove();
    });

    const title = document.createElement("title");
    title.textContent = seo.title;
    title.dataset.seo = "true";
    document.head.append(title);

    const canonicalLink = document.createElement("link");
    canonicalLink.rel = "canonical";
    canonicalLink.href = canonical;
    canonicalLink.dataset.seo = "true";
    document.head.append(canonicalLink);

    document.head.append(
      meta("description", seo.description),
      meta("robots", robots),
      meta("application-name", "Sidetone"),
      meta("og:type", seo.type ?? "website", true),
      meta("og:site_name", "Sidetone", true),
      meta("og:locale", "en_US", true),
      meta("og:title", seo.title, true),
      meta("og:description", seo.description, true),
      meta("og:url", canonical, true),
      meta("og:image", SOCIAL_IMAGE_URL, true),
      meta("og:image:type", "image/png", true),
      meta("og:image:width", String(SOCIAL_IMAGE_WIDTH), true),
      meta("og:image:height", String(SOCIAL_IMAGE_HEIGHT), true),
      meta("og:image:alt", SOCIAL_IMAGE_ALT, true),
      meta("twitter:card", "summary_large_image"),
      meta("twitter:title", seo.title),
      meta("twitter:description", seo.description),
      meta("twitter:image", SOCIAL_IMAGE_URL),
      meta("twitter:image:alt", SOCIAL_IMAGE_ALT),
    );

    if (seo.type === "article" && seo.publishedTime) {
      document.head.append(
        meta("article:published_time", seo.publishedTime, true),
        meta("article:modified_time", seo.modifiedTime ?? seo.publishedTime, true),
      );
    }

    if (page === "home") {
      document.head.append(
        meta("og:video", DEMO_VIDEO_URL, true),
        meta("og:video:secure_url", DEMO_VIDEO_URL, true),
        meta("og:video:type", "video/mp4", true),
        meta("og:video:width", "1280", true),
        meta("og:video:height", "720", true),
      );
    }

    if (seo.markdownAlternate) {
      const alternate = document.createElement("link");
      alternate.rel = "alternate";
      alternate.type = "text/markdown";
      alternate.href = seo.markdownAlternate;
      alternate.dataset.seo = "true";
      document.head.append(alternate);
    }

    const structuredData = page ? structuredDataForPage(page) : null;
    if (structuredData) {
      const script = document.createElement("script");
      script.type = "application/ld+json";
      script.text = JSON.stringify(structuredData).replaceAll("<", "\\u003c");
      script.dataset.seo = "true";
      document.head.append(script);
    }
  }, [pathname]);

  return null;
}
