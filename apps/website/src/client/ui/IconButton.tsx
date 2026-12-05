import type { ButtonHTMLAttributes, ReactNode } from "react";
import { variants } from "./cn";

/**
 * Icon button classes, for a `<button>` or for a link that should look like
 * one. Square, with no label beside the icon.
 *
 * secondary: the raised dark button.
 * ghost: no edge until hovered. The default.
 */
export const iconButtonStyles = variants({
  base: "inline-grid shrink-0 cursor-pointer place-items-center rounded-control t-quick disabled:cursor-default",
  variants: {
    variant: {
      secondary:
        "raised text-fg hover:bg-control-hover active:pressed disabled:bg-control disabled:text-fg-disabled",
      ghost:
        "border border-transparent text-fg-muted hover:bg-control hover:text-fg active:bg-control-press disabled:bg-transparent disabled:text-fg-disabled",
    },
    size: {
      md: "size-9",
      sm: "size-7",
    },
  },
  defaults: { variant: "ghost", size: "md" },
});

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> {
  /** What the button does, for assistive technology and its tooltip. */
  label: string;
  /** The glyph, 16px. */
  icon: ReactNode;
  variant?: "secondary" | "ghost";
  size?: "md" | "sm";
}

/** A square button whose whole face is one icon; its name is `label`. */
export function IconButton({
  label,
  icon,
  variant,
  size,
  className,
  type = "button",
  ...props
}: IconButtonProps) {
  return (
    <button
      {...props}
      aria-label={label}
      className={iconButtonStyles({ variant, size }, className)}
      title={label}
      type={type}
    >
      {icon}
    </button>
  );
}
