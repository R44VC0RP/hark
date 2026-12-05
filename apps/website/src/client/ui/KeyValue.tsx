import type { ReactNode } from "react";
import { cn } from "./cn";

/** Two-column key/value list separated by crisp 1px hairlines. */
export function KeyValueList({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn("divide-y divide-edge border-y border-edge", className)}>{children}</dl>;
}

/** One row inside a `KeyValueList`. */
export function KeyValueRow({
  label,
  value,
  mono = false,
  className,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[180px_minmax(0,1fr)] sm:items-baseline sm:gap-4",
        className,
      )}
    >
      <dt className="text-small text-fg-muted">{label}</dt>
      <dd className={cn("min-w-0 text-table text-fg", mono && "font-mono text-small")}>{value}</dd>
    </div>
  );
}
