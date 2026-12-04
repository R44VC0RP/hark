import type { ReactNode } from "react";
import { cn } from "./cn";

/**
 * A screen's title, one line about it, and its main actions. Every screen
 * starts with this, so the title sits at the same place on all of them.
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  /** One line. It is cut short rather than wrapped, so the header is always the same height. */
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex min-h-[3.25rem] items-start justify-between gap-4 pt-2 pb-6">
      <div className="min-w-0">
        <h1 className="truncate text-title font-medium text-fg">{title}</h1>
        {description ? (
          <p className="mt-1 truncate text-body text-fg-muted">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** The row of filters and tools between the header and the content. */
export function Toolbar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-4 flex flex-wrap items-center gap-x-2 gap-y-3", className)}>
      {children}
    </div>
  );
}

/** Pushes the rest of a toolbar to the right. */
export function ToolbarSpacer() {
  return <div className="hidden min-w-2 flex-1 sm:block" />;
}
