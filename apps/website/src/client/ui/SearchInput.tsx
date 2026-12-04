import { useEffect, useRef } from "react";
import { cn } from "./cn";
import { SearchIcon } from "./icons";
import { Kbd } from "./Kbd";

/**
 * A raised field for searching, with a key beside it that focuses it from
 * anywhere on the page.
 */
export function SearchInput({
  value,
  onChange,
  label,
  placeholder = "Search",
  shortcut,
  size = "lg",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The accessible name. */
  label: string;
  placeholder?: string;
  /** One key, such as "/", that focuses the field from anywhere on the page. */
  shortcut?: string;
  /** `md` is 36px, to sit in a toolbar with other controls; `lg` is 40px, as in a sidebar. */
  size?: "md" | "lg";
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!shortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== shortcut || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable) return;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [shortcut]);

  return (
    <div
      className={cn(
        "raised relative flex items-center rounded-control t-quick has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-tint",
        size === "md" ? "h-9" : "h-10",
        className,
      )}
    >
      <SearchIcon className="ml-3 shrink-0 text-fg-muted" />
      <input
        aria-label={label}
        className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-body text-fg outline-none placeholder:text-fg-muted [&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (value) onChange("");
          else event.currentTarget.blur();
        }}
        placeholder={placeholder}
        ref={input}
        data-focus="wrapped"
        type="search"
        value={value}
      />
      {shortcut ? (
        <Kbd className={cn("mr-2", value ? "invisible" : undefined)}>{shortcut}</Kbd>
      ) : null}
    </div>
  );
}
