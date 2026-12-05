import type { ButtonHTMLAttributes, ReactNode } from "react";
import { variants } from "./cn";
import { Spinner } from "./Spinner";

/**
 * Button classes, for a `<button>` or for a link that should look like one
 * (`<Link className={buttonStyles({ variant: "primary" })}>`).
 *
 * primary: the one main action on a screen. Neutral, light with dark text.
 * secondary: the raised dark button. The default.
 * ghost: no edge until hovered; for quiet actions in rows and bars.
 * danger: a red label on the raised button. Red fill only in a destructive confirmation.
 */
export const buttonStyles = variants({
  base: "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap select-none t-quick disabled:cursor-default aria-busy:cursor-default",
  variants: {
    variant: {
      primary:
        "raised-primary text-primary-fg hover:bg-primary-hover active:bg-primary-press disabled:border-edge-strong disabled:bg-control disabled:text-fg-disabled disabled:shadow-none",
      secondary:
        "raised text-fg hover:bg-control-hover active:pressed disabled:bg-control disabled:text-fg-disabled",
      ghost:
        "border border-transparent text-fg-muted hover:bg-control hover:text-fg active:bg-control-press disabled:bg-transparent disabled:text-fg-disabled",
      danger:
        "raised text-critical-fg hover:bg-control-hover active:pressed disabled:bg-control disabled:text-fg-disabled",
    },
    size: {
      md: "h-9 px-3.5 text-body",
      sm: "h-7 px-2.5 text-small",
    },
  },
  defaults: { variant: "secondary", size: "md" },
});

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "md" | "sm";
  /** Shows a spinner over the label. The button keeps its width and ignores presses. */
  loading?: boolean;
  /** An icon before the label, 16px. */
  icon?: ReactNode;
}

export function Button({
  variant,
  size,
  loading = false,
  icon,
  className,
  children,
  disabled,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      aria-busy={loading || undefined}
      className={buttonStyles({ variant, size }, className)}
      disabled={disabled || loading}
      type={type}
    >
      {/* The label stays in the layout while loading, so the width never changes. */}
      <span
        className={
          loading
            ? "inline-flex items-center gap-2 text-transparent [&>*]:opacity-0"
            : "inline-flex items-center gap-2"
        }
      >
        {icon ? <span className="-ml-0.5 grid size-4 place-items-center">{icon}</span> : null}
        {children}
      </span>
      {loading ? (
        <span className="absolute inset-0 grid place-items-center">
          <Spinner />
        </span>
      ) : null}
    </button>
  );
}
