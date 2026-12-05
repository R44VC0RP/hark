import { cn } from "./cn";

/**
 * A thin bar that fills from the left to show how far along something is. The
 * fill grows by scaling, so a new value never moves what is around it.
 */
export function Progress({
  value,
  label,
  className,
}: {
  /** How far along, 0 to 100. Anything outside that is clamped. */
  value: number;
  /** What is progressing, for assistive technology. */
  label: string;
  className?: string;
}) {
  const clamped = Number.isNaN(value) ? 0 : Math.min(100, Math.max(0, value));

  return (
    <div
      aria-label={label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(clamped)}
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-fill", className)}
      role="progressbar"
    >
      <div
        className="h-full w-full origin-left rounded-full bg-tint t-move"
        style={{ scale: `${clamped / 100} 1` }}
      />
    </div>
  );
}
