import type { ReactNode } from "react";
import { cn } from "./cn";

/**
 * A checkbox: an 18px box sunk into the page, with a tick that draws itself
 * when checked. The whole row is the label.
 */
export function Checkbox({
  checked,
  onChange,
  label,
  disabled = false,
  "aria-label": ariaLabel,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The text beside the box. Leave it out only when an aria-label names it. */
  label?: ReactNode;
  disabled?: boolean;
  /** What the box is for, when it has no visible label. */
  "aria-label"?: string;
  className?: string;
}) {
  return (
    <label
      className={cn(
        "group inline-flex items-center gap-2.5 rounded-inner text-body t-quick",
        disabled ? "cursor-default text-fg-disabled" : "cursor-pointer text-fg",
        className,
      )}
      data-focus="indicator"
    >
      <input
        aria-label={label ? undefined : ariaLabel}
        checked={checked}
        className="peer sr-only"
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      <span
        className={cn(
          "grid size-[18px] shrink-0 place-items-center rounded-inner t-quick",
          checked ? (disabled ? "raised text-fg-disabled" : "raised text-fg") : "sunk bg-well",
          !checked && !disabled && "group-hover:border-fg-muted",
        )}
      >
        {/* Always drawn, so the box keeps its size while the tick draws in and out. */}
        <svg
          aria-hidden="true"
          className={checked ? "opacity-100 t-quick" : "opacity-0 t-quick"}
          fill="none"
          height="12"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.75"
          viewBox="0 0 12 12"
          width="12"
        >
          <path
            className="t-move"
            d="m2.5 6.5 2.5 2.5 4.5-5.5"
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={checked ? 0 : 1.05}
          />
        </svg>
      </span>
      {label}
    </label>
  );
}
