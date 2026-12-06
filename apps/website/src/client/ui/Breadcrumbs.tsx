import type { ReactNode } from "react";
import { cn } from "./cn";
import { ChevronRightIcon } from "./icons";

/** Where this page sits. The caller supplies links; the last item is the page itself. */
export function Breadcrumbs({ items, className }: { items: ReactNode[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={cn("min-w-0", className)}>
      <ol className="flex min-w-0 items-center gap-2 text-body">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <li
              aria-current={last ? "page" : undefined}
              className={cn(
                "flex min-w-0 items-center gap-2",
                last
                  ? "font-medium text-fg"
                  : "shrink-[2] text-fg-muted [&_a]:rounded-inner [&_a]:t-quick [&_a:hover]:text-fg",
              )}
              // biome-ignore lint/suspicious/noArrayIndexKey: a trail is positional
              key={index}
            >
              {index > 0 ? <ChevronRightIcon className="shrink-0 text-fg-disabled" /> : null}
              <span className="-my-1 min-w-0 truncate py-1">{item}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
