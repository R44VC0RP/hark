import { type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "./cn";

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  /** A count beside the label. `null` holds its place until the number is known. */
  count?: number | null;
}

/**
 * One choice from a few, as a track with a single thumb that slides to the
 * chosen option. The chosen option is pressed into the track, darker than
 * it. It is a radio group, so the arrow keys move the choice.
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  /** What is being chosen, for assistive technology. */
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  const track = useRef<HTMLFieldSetElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  // The thumb is placed before it is allowed to move, so it never slides in from nowhere.
  const [placed, setPlaced] = useState(false);

  const measure = useCallback(() => {
    const chosen = track.current?.querySelector<HTMLElement>("[data-chosen]");
    if (chosen) setThumb({ left: chosen.offsetLeft, width: chosen.offsetWidth });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the thumb follows the value and the options' sizes
  useLayoutEffect(() => {
    measure();
  }, [measure, value, options]);

  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [measure]);

  return (
    <fieldset
      className={cn(
        "relative m-0 inline-flex h-9 max-w-full min-w-0 items-stretch overflow-x-auto rounded-control border-0 bg-track p-[3px] [scrollbar-width:none]",
        className,
      )}
      ref={track}
    >
      <legend className="sr-only">{label}</legend>
      {thumb ? (
        <span
          aria-hidden="true"
          className={cn(
            "sunk absolute top-[3px] bottom-[3px] left-0 rounded-inner bg-pit",
            placed && "t-move",
          )}
          style={{ width: thumb.width, translate: `${thumb.left}px 0` }}
        />
      ) : null}
      {options.map((option) => {
        const chosen = option.value === value;
        return (
          <label
            className={cn(
              "relative inline-flex cursor-pointer items-center gap-1.5 rounded-inner px-3 text-body font-medium whitespace-nowrap t-quick has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-tint",
              chosen ? "text-fg" : "text-fg-muted hover:text-fg",
            )}
            data-chosen={chosen ? "" : undefined}
            key={option.value}
          >
            <input
              checked={chosen}
              className="sr-only"
              name={name}
              onChange={() => onChange(option.value)}
              type="radio"
              value={option.value}
            />
            {option.label}
            {option.count !== undefined ? (
              <span className="min-w-4 text-center text-small text-fg-muted tabular-nums">
                {option.count ?? ""}
              </span>
            ) : null}
          </label>
        );
      })}
    </fieldset>
  );
}
