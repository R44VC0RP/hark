import { useId } from "react";
import { cn } from "./cn";

/**
 * A switch: a track with a thumb that slides from one side to the other. The
 * whole row is the label, so a click anywhere on it toggles the setting.
 */
export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  id,
  "aria-label": ariaLabel,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The text beside the track. Leave it out only when an aria-label names it. */
  label?: string;
  /** A quieter second line under the label. */
  description?: string;
  disabled?: boolean;
  id?: string;
  /** What the switch is for, when it has no visible label. */
  "aria-label"?: string;
  className?: string;
}) {
  const generatedId = useId();
  const controlId = id ?? generatedId;

  const control = (
    <button
      aria-checked={checked}
      aria-label={label ? undefined : ariaLabel}
      className={cn(
        "inline-flex h-5 w-9 shrink-0 rounded-full p-0.5 t-quick",
        checked && !disabled && "border border-primary bg-primary",
        checked && disabled && "border border-edge-strong bg-control",
        !checked && "sunk bg-pit",
        disabled ? "cursor-default" : "cursor-pointer",
        !label && className,
      )}
      disabled={disabled}
      id={controlId}
      onClick={() => onChange(!checked)}
      role="switch"
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "block size-3.5 rounded-full t-move",
          checked ? "translate-x-4" : "translate-x-0",
          !disabled && checked && "bg-primary-fg",
          !disabled && !checked && "bg-fg-muted",
          disabled && "bg-fg-disabled",
        )}
      />
    </button>
  );

  if (!label) return control;

  return (
    <label
      className={cn(
        "inline-flex items-start gap-2.5",
        disabled ? "cursor-default text-fg-disabled" : "cursor-pointer text-fg",
        className,
      )}
      htmlFor={controlId}
    >
      {control}
      <span className="min-w-0">
        <span className="block text-body">{label}</span>
        {description ? (
          <span className={cn("block text-small", !disabled && "text-fg-muted")}>
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}

export interface RadioOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
}

/**
 * One choice from a few. Each row is a native radio under a drawn circle, so
 * the arrow keys move the choice and the whole row is clickable.
 */
export function RadioGroup<T extends string = string>({
  value,
  onChange,
  options,
  label,
  name,
  orientation = "vertical",
  disabled = false,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly RadioOption<T>[];
  /** The accessible name for the group. */
  label: string;
  /** The form name the radios share. One is generated when left out. */
  name?: string;
  orientation?: "vertical" | "horizontal";
  disabled?: boolean;
  className?: string;
}) {
  const generatedName = useId();
  const groupName = name ?? generatedName;

  return (
    <div
      aria-label={label}
      className={cn(
        "flex",
        orientation === "horizontal"
          ? "flex-row flex-wrap gap-x-5 gap-y-2.5"
          : "flex-col gap-y-2.5",
        className,
      )}
      role="radiogroup"
    >
      {options.map((option) => {
        const chosen = option.value === value;
        const off = disabled || option.disabled;
        return (
          <label
            className={cn(
              "inline-flex items-start gap-2.5",
              off ? "cursor-default text-fg-disabled" : "cursor-pointer text-fg",
            )}
            data-focus="indicator"
            key={option.value}
          >
            <input
              checked={chosen}
              className="sr-only"
              disabled={off}
              name={groupName}
              onChange={() => onChange(option.value)}
              type="radio"
              value={option.value}
            />
            <span
              className={cn(
                "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full t-quick",
                chosen && !off && "border border-primary bg-control",
                chosen && off && "border border-edge-strong bg-control",
                !chosen && "sunk bg-pit",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "block size-1.5 rounded-full t-move",
                  chosen ? "scale-100" : "scale-0",
                  off ? "bg-fg-disabled" : "bg-primary",
                )}
              />
            </span>
            <span className="min-w-0">
              <span className="block text-body">{option.label}</span>
              {option.description ? (
                <span className={cn("block text-small", !off && "text-fg-muted")}>
                  {option.description}
                </span>
              ) : null}
            </span>
          </label>
        );
      })}
    </div>
  );
}
