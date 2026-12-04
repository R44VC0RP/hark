import {
  Children,
  isValidElement,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "./cn";
import { CheckIcon, ChevronDownIcon } from "./icons";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface OptionElementProps {
  value?: string | number;
  disabled?: boolean;
  children?: ReactNode;
}

function readLabel(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(readLabel).join("");
  return "";
}

function optionsFromChildren(children: ReactNode): SelectOption[] {
  const result: SelectOption[] = [];
  for (const child of Children.toArray(children)) {
    if (!isValidElement(child)) continue;
    const element = child as ReactElement<OptionElementProps>;
    if (element.type !== "option") continue;
    const label = readLabel(element.props.children);
    const value = element.props.value !== undefined ? String(element.props.value) : label;
    result.push({ value, label, disabled: Boolean(element.props.disabled) });
  }
  return result;
}

/**
 * Custom raised select backed by our own popover listbox (never the browser's
 * native OS popup). Accepts either an `options` array or `<option>` children,
 * and supports `onValueChange` or standard `onChange(event)` handlers.
 */
export function Select({
  value,
  defaultValue,
  onValueChange,
  onChange,
  options: optionsProp,
  children,
  placeholder,
  disabled = false,
  size = "md",
  align = "start",
  className,
  menuClassName,
  id: idProp,
  name,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onChange?: (event: { target: { value: string }; currentTarget: { value: string } }) => void;
  options?: readonly SelectOption[];
  children?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  align?: "start" | "end";
  className?: string;
  menuClassName?: string;
  id?: string;
  name?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const options = useMemo(
    () => (optionsProp ? [...optionsProp] : optionsFromChildren(children)),
    [optionsProp, children],
  );
  const controlled = value !== undefined;
  const [internal, setInternal] = useState(
    () => defaultValue ?? options.find((item) => !item.disabled)?.value ?? "",
  );
  const currentValue = controlled ? value : internal;
  const selected = options.find((item) => item.value === currentValue);

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [dropUp, setDropUp] = useState(false);

  const generatedId = useId();
  const listId = `${generatedId}-list`;
  const root = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typeBuffer = useRef("");
  const typeTimer = useRef<number | null>(null);

  const commit = useCallback(
    (next: string) => {
      if (!controlled) setInternal(next);
      if (next !== currentValue) {
        onValueChange?.(next);
        onChange?.({ target: { value: next }, currentTarget: { value: next } });
      }
      setOpen(false);
      triggerRef.current?.focus();
    },
    [controlled, currentValue, onChange, onValueChange],
  );

  const firstEnabled = useCallback(
    (start = 0, step = 1): number => {
      if (options.length === 0) return -1;
      for (let i = 0; i < options.length; i++) {
        const index = (start + i * step + options.length) % options.length;
        if (!options[index]?.disabled) return index;
      }
      return -1;
    },
    [options],
  );

  const openMenu = useCallback(
    (prefer?: "first" | "last") => {
      if (disabled || options.length === 0) return;
      const selectedIdx = options.findIndex(
        (item) => item.value === currentValue && !item.disabled,
      );
      const start =
        prefer === "first"
          ? firstEnabled(0, 1)
          : prefer === "last"
            ? firstEnabled(options.length - 1, -1)
            : selectedIdx >= 0
              ? selectedIdx
              : firstEnabled(0, 1);
      setActiveIndex(start);
      setOpen(true);
    },
    [currentValue, disabled, firstEnabled, options],
  );

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const estimated = Math.min(options.length * 36 + 10, 264);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    setDropUp(spaceBelow < estimated && spaceAbove > spaceBelow);
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const optionEl = listRef.current?.children[activeIndex] as HTMLElement | undefined;
    optionEl?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  useEffect(() => {
    return () => {
      if (typeTimer.current !== null) window.clearTimeout(typeTimer.current);
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openMenu();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        openMenu("last");
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => firstEnabled(prev < 0 ? 0 : prev + 1, 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => firstEnabled(prev < 0 ? options.length - 1 : prev - 1, -1));
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(firstEnabled(0, 1));
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(firstEnabled(options.length - 1, -1));
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const target = options[activeIndex];
      if (target && !target.disabled) commit(target.value);
      return;
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      typeBuffer.current += event.key.toLowerCase();
      if (typeTimer.current !== null) window.clearTimeout(typeTimer.current);
      typeTimer.current = window.setTimeout(() => {
        typeBuffer.current = "";
      }, 500);
      const hit = options.findIndex(
        (item) => !item.disabled && item.label.toLowerCase().startsWith(typeBuffer.current),
      );
      if (hit >= 0) setActiveIndex(hit);
    }
  };

  return (
    <div
      className={cn("relative inline-flex", size === "sm" ? "h-8" : "h-9", className)}
      ref={root}
    >
      {name ? <input name={name} type="hidden" value={currentValue} /> : null}
      <button
        role="combobox"
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        aria-controls={open ? listId : undefined}
        aria-describedby={ariaDescribedBy}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-invalid={ariaInvalid}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn(
          "raised inline-flex h-full w-full cursor-pointer items-center justify-between gap-2 rounded-control pr-2.5 pl-3 text-left font-medium text-fg t-quick hover:bg-control-hover active:pressed disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-control",
          size === "sm" ? "text-small" : "text-body",
          open && "border-edge-focus bg-control-hover",
          ariaInvalid && "border-critical",
        )}
        data-state={open ? "open" : "closed"}
        disabled={disabled}
        id={idProp}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
        ref={triggerRef}
        type="button"
      >
        <span className={cn("min-w-0 flex-1 truncate", !selected && "text-fg-muted")}>
          {selected?.label ?? placeholder ?? ""}
        </span>
        <ChevronDownIcon className="shrink-0 text-fg-muted" />
      </button>

      {open ? (
        <div
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            "pop-in absolute z-50 max-h-64 min-w-full overflow-y-auto rounded-card border border-edge-strong bg-overlay p-1 shadow-float",
            dropUp ? "bottom-full mb-1.5" : "top-full mt-1.5",
            align === "end" ? "right-0" : "left-0",
            menuClassName,
          )}
          id={listId}
          ref={listRef}
          role="listbox"
        >
          {options.map((option, index) => {
            const isSelected = option.value === currentValue;
            const isActive = index === activeIndex;
            return (
              <button
                aria-disabled={option.disabled || undefined}
                aria-selected={isSelected}
                className={cn(
                  "flex min-h-8 w-full cursor-pointer items-center justify-between gap-2.5 rounded-inner px-2.5 py-1.5 text-left text-body whitespace-nowrap text-fg select-none t-quick",
                  isActive && !option.disabled && "bg-control",
                  option.disabled && "cursor-default text-fg-disabled",
                )}
                data-checked={isSelected ? "true" : undefined}
                disabled={option.disabled}
                id={`${listId}-${index}`}
                key={option.value}
                onClick={() => {
                  if (!option.disabled) commit(option.value);
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onMouseEnter={() => {
                  if (!option.disabled) setActiveIndex(index);
                }}
                role="option"
                tabIndex={-1}
                type="button"
              >
                <span className="truncate">{option.label}</span>
                <CheckIcon
                  className={cn(
                    "size-3.5 shrink-0 text-fg-muted",
                    isSelected ? "opacity-100" : "opacity-0",
                  )}
                />
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
