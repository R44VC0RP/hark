import { cn } from "./cn";

/** A small ring that turns: the only thing, with the listening pulse, that loops. */
export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("spin size-4", className)}
      fill="none"
      role={label ? "img" : undefined}
      viewBox="0 0 16 16"
    >
      <circle cx="8" cy="8" opacity="0.25" r="6" stroke="currentColor" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}
