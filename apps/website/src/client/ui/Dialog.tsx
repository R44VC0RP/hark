import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button";
import { cn } from "./cn";
import { useModalFocus } from "./focus";
import { IconButton } from "./IconButton";
import { CloseIcon } from "./icons";

const SIZES = { sm: "max-w-md", md: "max-w-lg", lg: "max-w-2xl" };

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  size?: "sm" | "md" | "lg";
  busy?: boolean;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * A floating panel over the page. It mounts only while `open` and portals to
 * the body, so no scrolling well clips it. Focus moves to the first
 * `[data-autofocus]` element inside it, or to the panel itself; Escape and a
 * press on the scrim close it unless `busy`.
 */
export function Dialog({ open, ...props }: DialogProps) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(<DialogPanel {...props} />, document.body);
}

function DialogPanel({
  onClose,
  title,
  description,
  size = "md",
  busy = false,
  footer,
  children,
  className,
}: Omit<DialogProps, "open">) {
  const titleId = useId();
  const descriptionId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const pressedOnScrim = useRef(false);
  useModalFocus(panel, { onEscape: busy ? undefined : onClose });

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const target = panel.current?.querySelector<HTMLElement>("[data-autofocus]");
      (target ?? panel.current)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <div data-ui="dark">
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the scrim is a mouse shortcut; Escape and the Close button are the keyboard path */}
      <div
        className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
        onClick={(event) => {
          const startedOnScrim = pressedOnScrim.current;
          pressedOnScrim.current = false;
          if (startedOnScrim && event.target === event.currentTarget && !busy) onClose();
        }}
        onPointerDown={(event) => {
          pressedOnScrim.current = event.target === event.currentTarget;
        }}
      >
        <div
          aria-describedby={description ? descriptionId : undefined}
          aria-labelledby={titleId}
          aria-modal="true"
          className={cn(
            "pop-in relative flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-card border border-edge-strong bg-overlay shadow-float outline-none",
            SIZES[size],
            className,
          )}
          data-focus="container"
          ref={panel}
          role="dialog"
          tabIndex={-1}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-4">
            <div className="min-w-0">
              <h2 className="text-body font-medium text-fg" id={titleId}>
                {title}
              </h2>
              {description ? (
                <p className="mt-1 text-small text-fg-muted" id={descriptionId}>
                  {description}
                </p>
              ) : null}
            </div>
            <IconButton
              disabled={busy}
              icon={<CloseIcon />}
              label="Close"
              onClick={onClose}
              size="sm"
            />
          </div>
          <div className="scroll-area min-h-0 flex-1 px-5 py-4">{children}</div>
          {footer ? (
            <div className="flex items-center justify-end gap-2 border-t border-edge px-5 py-3.5">
              {footer}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** A row of dialog actions, for content that renders its own submit button inside a form. */
export function DialogFooter({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("flex items-center justify-end gap-2", className)}>{children}</div>;
}

/** A small dialog that asks before an action. The caller keeps `busy` set while a promise settles. */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  busy = false,
  error,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
}) {
  return (
    <Dialog
      busy={busy}
      description={description}
      footer={
        <DialogFooter>
          <Button disabled={busy} onClick={onClose} variant="secondary">
            {cancelLabel}
          </Button>
          <Button
            className={
              danger
                ? "border-critical bg-critical text-fg hover:bg-critical/90 active:bg-critical/90"
                : undefined
            }
            loading={busy}
            onClick={onConfirm}
            variant={danger ? "danger" : "primary"}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      }
      onClose={onClose}
      open={open}
      size="sm"
      title={title}
    >
      {error ? (
        <p className="text-small text-critical-fg" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
