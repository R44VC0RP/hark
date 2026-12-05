import type { ReactNode } from "react";
import { cn } from "./cn";

/** A bordered group on the shell or the well. Never inside another card. */
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-card border border-edge-strong bg-track p-4", className)}>
      {children}
    </div>
  );
}

export function CardTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-body font-medium text-fg">{children}</h3>;
}

export function CardText({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-small text-fg-muted">{children}</p>;
}
