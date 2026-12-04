import { dropLeftoverPreviews, followLink, linkWhileRunning } from "../src/lib/navigation";
import { appLinkForInvite } from "../src/lib/teams";

/**
 * Expo Router calls this for every incoming URL before handling it and
 * awaits the result (null: handled here, or dropped). An invite's web link
 * (`https://hark.fyi/join/<code>`, from a universal link or the invite
 * page's Smart App Banner) becomes `hark://join/<code>` first, so it opens
 * the same Join sheet. The launch URL then passes through unchanged. While the app is running, screens left
 * preloaded by a dismissed `Link.Preview` are dropped first, links to the
 * launch chain go straight to the Inbox, the sheet on top closes first
 * (waiting for Reply's draft prompt when it has one), and links into a tab
 * open as [root, target] in that tab (`src/lib/navigation.ts`).
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null | Promise<string | null> {
  const url = appLinkForInvite(path) ?? path;
  if (initial) return url;
  dropLeftoverPreviews();
  return followLink(linkWhileRunning(url));
}
