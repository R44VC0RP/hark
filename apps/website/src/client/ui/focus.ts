import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open dialogs, oldest first. Only the newest one holds the keyboard. */
const open: object[] = [];

export interface ModalFocusOptions {
  /** Called when Escape is pressed while this modal is the topmost one open. */
  onEscape?: () => void;
}

/**
 * Keeps keyboard focus inside an open dialog and hands it back to whatever
 * opened the dialog when it closes. Tab and Shift+Tab wrap around the
 * dialog's own controls, so the page behind can't be reached while it is
 * open; a dialog opened from another dialog takes over until it closes.
 * When `onEscape` is given, only the topmost open modal handles Escape.
 */
export function useModalFocus(
  panel: RefObject<HTMLElement | null>,
  options?: ModalFocusOptions,
): void {
  const onEscapeRef = useRef(options?.onEscape);
  onEscapeRef.current = options?.onEscape;

  useEffect(() => {
    const token = {};
    open.push(token);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const onKeyDown = (event: KeyboardEvent) => {
      const element = panel.current;
      if (!element || open.at(-1) !== token || event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (onEscapeRef.current) {
          event.preventDefault();
          event.stopImmediatePropagation();
          onEscapeRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const items = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (item) => item.getClientRects().length > 0,
      );
      const first = items[0];
      const last = items.at(-1);
      const active = document.activeElement;
      if (!first || !last) {
        event.preventDefault();
        element.focus();
      } else if (!element.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || active === element)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const index = open.indexOf(token);
      if (index >= 0) open.splice(index, 1);
      if (opener?.isConnected) opener.focus();
    };
  }, [panel]);
}
