import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "./index.css";
import { seoPageForPath } from "../shared/seo";
import { App } from "./App";

// Development only: keeps a record of layout shifts (window.__harkShifts).
if (import.meta.env.DEV) {
  void import("./dev/layout-shift").then((probe) => probe.watchLayoutShifts());
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

const tree = (
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);

function canHydrate(container: HTMLElement): boolean {
  if (!container.firstChild) return false;
  const canonical = document
    .querySelector<HTMLLinkElement>('link[rel="canonical"][data-seo]')
    ?.getAttribute("href");
  const rawPath = window.location.pathname;
  const currentPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;
  if (canonical) {
    try {
      return new URL(canonical).pathname === currentPath;
    } catch {
      return false;
    }
  }
  // Prerendered 404.html has no canonical link. Only hydrate it when the URL is
  // actually unknown so a cached 404 never mismatches a case-variant or trailing-slash route.
  const lower = currentPath.toLowerCase();
  if (seoPageForPath(lower)) return false;
  if (
    lower === "/join" ||
    lower.startsWith("/join/") ||
    lower.startsWith("/dashboard/") ||
    lower === "/oauth/consent" ||
    lower === "/unsubscribe" ||
    lower === "/pricing"
  ) {
    return false;
  }
  return true;
}

// Public routes ship prerendered markup, while private application routes use an
// empty shell. Adopt either shape without maintaining separate client entries.
if (canHydrate(root)) {
  hydrateRoot(root, tree);
} else {
  if (root.firstChild) root.replaceChildren();
  createRoot(root).render(tree);
}
