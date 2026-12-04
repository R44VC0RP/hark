import { useCallback, useState } from "react";
import { ConfirmDialog as UiConfirmDialog } from "../ui";

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Label for the confirming button, e.g. "Delete". Defaults to "Confirm". */
  confirmLabel?: string;
  /** Renders the confirming button in the danger style. */
  destructive?: boolean;
}

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

/**
 * Promise-based replacement for window.confirm, rendered with Hark UI's
 * ConfirmDialog.
 */
export function useConfirm() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setPending((current) => {
          current?.resolve(false);
          return { options, resolve };
        });
      }),
    [],
  );

  const dialog = (
    <UiConfirmDialog
      confirmLabel={pending?.options.confirmLabel ?? "Confirm"}
      danger={pending?.options.destructive}
      description={pending?.options.message}
      onClose={() => {
        if (!pending) return;
        pending.resolve(false);
        setPending(null);
      }}
      onConfirm={() => {
        if (!pending) return;
        pending.resolve(true);
        setPending(null);
      }}
      open={pending !== null}
      title={pending?.options.title ?? ""}
    />
  );

  return { confirm, dialog };
}
