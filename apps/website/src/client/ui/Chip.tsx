import type { ReactNode } from "react";
import { cn } from "./cn";

/**
 * A small raised label, such as the number beside a navigation item.
 * `Count` is the number form.
 */
export function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "raised inline-flex min-h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-badge px-1.5 text-small font-medium text-fg tabular-nums",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A count in a Chip: the value, or `max+` once it goes past the maximum shown. */
export function Count({
  value,
  max = 99,
  className,
}: {
  value: number;
  /** The largest number shown before the label becomes `max+`. */
  max?: number;
  className?: string;
}) {
  return <Chip className={className}>{value > max ? `${max}+` : value}</Chip>;
}
