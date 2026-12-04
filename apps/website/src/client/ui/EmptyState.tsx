import type { ReactNode } from "react";
import { cn } from "./cn";

/** Centered empty state for a page or section with no data yet. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-card border border-edge bg-band/40 px-6 py-12 text-center",
        className,
      )}
    >
      {icon ? (
        <span className="mb-3 grid size-9 place-items-center rounded-control border border-edge-strong bg-control text-fg-muted">
          {icon}
        </span>
      ) : null}
      <p className="text-body font-medium text-fg">{title}</p>
      {description ? <p className="mt-1 max-w-md text-small text-fg-muted">{description}</p> : null}
      {action ? <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
