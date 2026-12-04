import { cn } from "./cn";

/**
 * A placeholder with the exact size of what will replace it; the caller sets
 * that size (`<Skeleton className="h-4 w-32" />`). It never stands in for
 * something of a different size.
 */
export function Skeleton({
  className,
  round = false,
}: {
  className?: string;
  /** For a placeholder that stands in for an avatar. */
  round?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "shimmer block bg-control",
        round ? "rounded-full" : "rounded-inner",
        className,
      )}
    />
  );
}
