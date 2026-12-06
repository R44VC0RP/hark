import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "./cn";

const ITEM = '[role="menuitem"]:not([aria-disabled="true"])';

/** Classes for one row of a menu: a `<button>` or a link with `role="menuitem"`. */
export const menuItemStyles =
  "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-inner px-2.5 py-1.5 text-left text-body text-fg t-quick hover:bg-control focus-visible:bg-control aria-disabled:cursor-default aria-disabled:text-fg-disabled";

/**
 * A button that opens a small menu below itself. The menu closes on Escape
 * (focus returns to the button), on a press outside it, and when focus
 * leaves it; the arrow keys, Home and End move between its items.
 *
 * `trigger` renders the button and must spread the props it is given.
 * `children` renders the items and is given a function that closes the menu.
 */
export function DropdownMenu({
  label,
  trigger,
  children,
  align = "start",
  className,
  menuClassName,
}: {
  /** What the menu is, for assistive technology. */
  label: string;
  trigger: (props: {
    "aria-haspopup": "menu";
    "aria-expanded": boolean;
    "aria-controls": string;
    onClick: () => void;
  }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "start" | "end";
  className?: string;
  /** Sizing for the menu, e.g. a width. */
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>(ITEM)?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setOpen(false);
      root.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      setOpen(false);
      root.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      setOpen(false);
      root.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? list[(at + 1) % list.length]
        : event.key === "ArrowUp"
          ? list[(at - 1 + list.length) % list.length]
          : event.key === "Home"
            ? list[0]
            : event.key === "End"
              ? list.at(-1)
              : null;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys are handled here for the button and the menu together
    <div className={cn("relative", className)} onKeyDown={onKeyDown} ref={root}>
      {trigger({
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": id,
        onClick: () => setOpen((value) => !value),
      })}
      {open ? (
        <div
          aria-label={label}
          className={cn(
            "pop-in absolute top-full z-50 mt-1.5 min-w-48 rounded-card border border-edge-strong bg-overlay p-1 shadow-float",
            align === "end" ? "right-0" : "left-0",
            menuClassName,
          )}
          id={id}
          ref={menu}
          role="menu"
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}

/** A thin line between groups of menu items. */
export function MenuDivider() {
  return <hr className="my-1 border-0 border-t border-edge" />;
}
