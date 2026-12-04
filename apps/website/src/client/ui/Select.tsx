import type { SelectHTMLAttributes } from "react";
import { cn } from "./cn";
import { ChevronDownIcon } from "./icons";

/** The platform's own select, dressed as a raised control. */
export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cn("relative inline-flex h-9", className)}>
      <select
        {...props}
        className="raised h-full w-full cursor-pointer appearance-none rounded-control pr-8 pl-3 text-body font-medium text-fg t-quick hover:bg-control-hover disabled:cursor-default disabled:text-fg-disabled"
      >
        {children}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-muted" />
    </span>
  );
}
