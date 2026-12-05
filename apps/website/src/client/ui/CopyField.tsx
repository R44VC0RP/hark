import { useEffect, useState } from "react";
import { Button } from "./Button";
import { cn } from "./cn";
import { CheckIcon } from "./icons";

/** Copies a value, falling back to selection when the clipboard API is unavailable. */
async function writeClipboard(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // The clipboard API needs a secure context; a selected textarea works without one.
  }

  const active = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  try {
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    active?.focus();
  }
}

/**
 * A copy action whose label swaps to "Copied" without moving anything: both
 * states share a grid cell, and the wider one sets the width.
 */
function CopyControl({
  value,
  label = "Copy",
  variant = "secondary",
  onCopy,
}: {
  value: string;
  label?: string;
  variant?: "secondary" | "ghost";
  onCopy?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    if (!(await writeClipboard(value))) return;
    setCopied(true);
    onCopy?.();
  };

  return (
    <Button onClick={() => void copy()} size="sm" variant={variant}>
      <span className="grid">
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
        >
          <CheckIcon className="shrink-0" />
          Copied
        </span>
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
        >
          {label}
        </span>
        <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5">
          {copied ? (
            <>
              <CheckIcon className="shrink-0" />
              Copied
            </>
          ) : (
            label
          )}
        </span>
      </span>
    </Button>
  );
}

/** A sunk field showing a value with a Copy button, optionally masked or named above. */
export function CopyField({
  value,
  label,
  copyLabel,
  secret = false,
  onCopy,
  className,
}: {
  value: string;
  /** A name above the field. */
  label?: string;
  /** The copy button's label. Defaults to "Copy". */
  copyLabel?: string;
  /** Masks the value until "Show" is pressed. */
  secret?: boolean;
  /** Called after the value is copied. */
  onCopy?: () => void;
  className?: string;
}) {
  const [revealed, setRevealed] = useState(false);

  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label ? <span className="text-small font-medium text-fg">{label}</span> : null}
      <div className="sunk flex h-9 items-center gap-2 rounded-control bg-pit pl-3 pr-1">
        <code className="min-w-0 flex-1 truncate font-mono text-small text-fg">
          {secret && !revealed ? "\u2022".repeat(value.length) : value}
        </code>
        {secret ? (
          <Button onClick={() => setRevealed((current) => !current)} size="sm" variant="ghost">
            {revealed ? "Hide" : "Show"}
          </Button>
        ) : null}
        <CopyControl label={copyLabel} onCopy={onCopy} value={value} />
      </div>
    </div>
  );
}

/** A code panel with a top bar and a Copy button. */
export function CodeBlock({
  code,
  label,
  copyValue,
  className,
}: {
  code: string;
  /** A name in the top bar. */
  label?: string;
  /** What the Copy button writes; the panel's code by default. */
  copyValue?: string;
  className?: string;
}) {
  return (
    <div className={cn("sunk overflow-hidden rounded-card bg-pit", className)}>
      <div className="flex h-9 items-center justify-between border-b border-edge bg-band px-3">
        <span className="min-w-0 truncate text-small font-medium text-fg">{label}</span>
        <CopyControl value={copyValue ?? code} variant="ghost" />
      </div>
      <pre className="overflow-x-auto px-3.5 py-3 font-mono text-small leading-5 text-fg">
        <code>{code}</code>
      </pre>
    </div>
  );
}
