import type { ReactNode } from "react";
import { cn } from "./cn";

/** A key to press, set into whatever it sits on. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-grid h-6 min-w-6 shrink-0 place-items-center rounded-inner border border-edge-strong bg-band px-1.5 font-ui text-small text-fg-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
