import { cn } from "./cn";

/** Single 1px horizontal divider between sections. */
export function Divider({ className }: { className?: string }) {
  return <hr className={cn("border-0 border-t border-edge", className)} />;
}
