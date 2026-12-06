/**
 * Shared class names for the few control styles the site uses. Kept as plain
 * strings so they compose with layout utilities at the call site.
 */

/** White pill with green type: the one primary action per view. */
export const primaryButton =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full bg-white px-5 text-[15px] font-medium text-green transition-[background-color,transform] duration-150 hover:bg-white/90 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50";

/** Quiet pill for secondary actions in lists and dialogs. */
export const secondaryButton =
  "inline-flex h-9 items-center justify-center gap-2 rounded-full border border-line-strong px-4 text-sm font-medium text-ink transition-colors hover:bg-surface-hover hover:text-white disabled:pointer-events-none disabled:opacity-50";

/** Plain white text link with a trailing arrow (wrap the arrow in a span). */
export const textLink =
  "group inline-flex items-center gap-1.5 text-[15px] text-white [&>span]:inline-block [&>span]:transition-transform hover:[&>span]:translate-x-[3px]";
