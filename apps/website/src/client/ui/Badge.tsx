import type { ReactNode } from "react";
import { cn } from "./cn";

export type Tone = "neutral" | "critical" | "warning" | "notice" | "calm" | "ok" | "info";

const DOT: Record<Tone, string> = {
  neutral: "bg-fg-muted",
  critical: "bg-critical",
  warning: "bg-warning",
  notice: "bg-notice",
  calm: "bg-calm",
  ok: "bg-ok",
  info: "bg-tint",
};

/** A status as a dot: the only place a status colour appears. */
export function StatusDot({ tone = "neutral", className }: { tone?: Tone; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("size-1.5 shrink-0 rounded-full t-quick", DOT[tone], className)}
    />
  );
}

/**
 * A small rounded rectangle with a status dot and a label. The label is
 * always neutral; the dot carries the colour.
 */
export function Badge({
  tone = "neutral",
  dot = true,
  className,
  children,
}: {
  tone?: Tone;
  /** Leave the dot out for a plain label, such as "Low urgency". */
  dot?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-badge border border-edge-strong bg-track px-2 text-[10.5px] leading-none font-medium tracking-[0.06em] uppercase whitespace-nowrap text-fg",
        className,
      )}
    >
      {dot ? <StatusDot tone={tone} /> : null}
      {children}
    </span>
  );
}
