import { type KeyboardEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import { cn } from "./cn";

export interface TabItem<T extends string = string> {
  value: T;
  label: string;
  /** A count beside the label. */
  count?: number;
  disabled?: boolean;
}

/**
 * Sections of one screen, one at a time, as a row of tabs with a single
 * underline that slides to the chosen tab. The arrow keys, Home and End move
 * between the tabs and choose as they go, skipping the disabled ones.
 */
export function Tabs<T extends string = string>({
  value,
  onChange,
  items,
  label,
  className,
}: {
  value: T;
  items: readonly TabItem<T>[];
  onChange: (value: T) => void;
  /** What is being chosen, for assistive technology. */
  label: string;
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const [underline, setUnderline] = useState<{ left: number; width: number } | null>(null);
  // The underline is placed before it is allowed to move, so it never slides in from nowhere.
  const [placed, setPlaced] = useState(false);

  const measure = useCallback(() => {
    const chosen = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (chosen) setUnderline({ left: chosen.offsetLeft, width: chosen.offsetWidth });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the underline follows the value and the tabs' sizes
  useLayoutEffect(() => {
    measure();
  }, [measure, value, items]);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const tab of element.querySelectorAll('[role="tab"]')) observer.observe(tab);
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [measure]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) return;
    const at = enabled.findIndex((item) => item.value === value);
    const next =
      event.key === "ArrowRight"
        ? enabled[(at + 1) % enabled.length]
        : event.key === "ArrowLeft"
          ? enabled[(at - 1 + enabled.length) % enabled.length]
          : event.key === "Home"
            ? enabled[0]
            : event.key === "End"
              ? enabled.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    buttons.current[items.indexOf(next)]?.focus();
    onChange(next.value);
  };

  return (
    <div
      aria-label={label}
      className={cn(
        "relative flex max-w-full min-w-0 overflow-x-auto border-b border-edge [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
      ref={list}
      role="tablist"
    >
      {underline ? (
        <span
          aria-hidden="true"
          className={cn("absolute bottom-0 left-0 h-0.5 bg-fg", placed && "t-move")}
          style={{ transform: `translateX(${underline.left}px)`, width: underline.width }}
        />
      ) : null}
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <button
            aria-selected={active}
            className={cn(
              "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-inner px-3 text-body font-medium whitespace-nowrap t-quick",
              item.disabled
                ? "cursor-default text-fg-disabled"
                : cn("cursor-pointer", active ? "text-fg" : "text-fg-muted hover:text-fg"),
            )}
            data-focus="inset"
            disabled={item.disabled}
            key={item.value}
            onClick={() => onChange(item.value)}
            onKeyDown={onKeyDown}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            role="tab"
            tabIndex={active ? 0 : -1}
            type="button"
          >
            {item.label}
            {item.count !== undefined ? (
              <span className="text-small text-fg-muted tabular-nums">{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
