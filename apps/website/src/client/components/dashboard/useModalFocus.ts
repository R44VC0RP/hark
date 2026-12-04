import { type RefObject, useEffect } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open dialogs, oldest first. Only the newest one holds the keyboard. */
const open: object[] = [];

/**
 * Keeps keyboard focus inside an open dialog and hands it back to whatever
 * opened the dialog when it closes. Tab and Shift+Tab wrap around the
 * dialog's own controls, so the page behind can't be reached while it is
 * open; a dialog opened from another dialog takes over until it closes.
 */
export function useModalFocus(panel: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const token = {};
    open.push(token);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const onKeyDown = (event: KeyboardEvent) => {
      const element = panel.current;
      if (event.key !== "Tab" || !element || open.at(-1) !== token) return;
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
      open.splice(open.indexOf(token), 1);
      if (opener?.isConnected) opener.focus();
    };
  }, [panel]);
}
