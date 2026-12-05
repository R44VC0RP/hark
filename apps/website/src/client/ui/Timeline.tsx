import type { ReactNode } from "react";
import { StatusDot, type Tone } from "./Badge";
import { cn } from "./cn";

/** Vertical event timeline for a page's history or activity log. */
export function Timeline({ className, children }: { className?: string; children: ReactNode }) {
  return <ol className={cn("relative space-y-0", className)}>{children}</ol>;
}

/** One entry in a `Timeline`. */
export function TimelineItem({
  tone = "neutral",
  title,
  meta,
  detail,
  last = false,
  className,
}: {
  tone?: Tone;
  title: ReactNode;
  meta?: ReactNode;
  detail?: ReactNode;
  last?: boolean;
  className?: string;
}) {
  return (
    <li className={cn("relative flex gap-3 pb-4 last:pb-0", className)}>
      <div className="relative flex w-4 shrink-0 flex-col items-center pt-1.5">
        <StatusDot tone={tone} />
        {!last ? <span aria-hidden="true" className="mt-1.5 w-px flex-1 bg-edge" /> : null}
      </div>
      <div className="min-w-0 flex-1 pb-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <div className="text-table text-fg">{title}</div>
          {meta ? <span className="text-small text-fg-muted tabular-nums">{meta}</span> : null}
        </div>
        {detail ? <div className="mt-1 text-small text-fg-muted">{detail}</div> : null}
      </div>
    </li>
  );
}
