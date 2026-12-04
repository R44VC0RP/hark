import type { AppDto, OncallPersonDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  Avatar,
  AvatarStack,
  cn,
  Dialog,
  FormError,
  inputStyles,
  SegmentedControl,
  type Tone,
  Badge as UiBadge,
  EmptyState as UiEmptyState,
  Select as UiSelect,
  Switch as UiSwitch,
} from "../ui";

export { errorMessage, relativeTime, useNow } from "../lib/format";

/**
 * Shared dashboard adapters backed directly by `src/client/ui/`.
 * All colour, radius, border, shadow and motion comes from Hark UI tokens.
 */

/** Flat dark panel holding hairline-separated rows. */
export const LIST_PANEL =
  "divide-y divide-edge rounded-card border border-edge bg-band/40 px-4 sm:px-5";

/** Top-level dashboard section spacing. */
export const SECTION = "mt-8 border-t border-edge pt-7";

/** Raised dark text input matching `ui/Input`. */
export const INPUT = cn(inputStyles, "h-9 px-3 text-body");

export function SectionHeading({
  id,
  title,
  description,
  action,
}: {
  id: string;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="min-w-0 text-[16px] leading-6 font-medium text-fg" id={id}>
          {title}
        </h2>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {description ? <p className="mt-1 text-small text-fg-muted">{description}</p> : null}
    </div>
  );
}

export function InlineCode({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded-inner border border-edge bg-track px-1.5 py-px font-mono text-[0.86em] text-fg">
      {children}
    </code>
  );
}

export function EmptyState({ title, children }: { title: string; children?: React.ReactNode }) {
  return <UiEmptyState description={children} title={title} />;
}

export function ErrorText({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  if (typeof children === "string") return <FormError className="mt-3" message={children} />;
  return (
    <p className="mt-3 text-small text-critical-fg" role="alert">
      {children}
    </p>
  );
}

const BADGE_TONE: Record<
  "quiet" | "outline" | "strong" | "danger" | "warn" | "ok",
  { tone: Tone; dot: boolean }
> = {
  quiet: { tone: "neutral", dot: false },
  outline: { tone: "neutral", dot: false },
  strong: { tone: "info", dot: true },
  danger: { tone: "critical", dot: true },
  warn: { tone: "warning", dot: true },
  ok: { tone: "ok", dot: true },
};

/** Small-caps Hark UI badge adapter. */
export function Badge({
  children,
  tone = "quiet",
}: {
  children: React.ReactNode;
  tone?: "quiet" | "outline" | "strong" | "danger" | "warn" | "ok";
}) {
  const mapped = BADGE_TONE[tone];
  return (
    <UiBadge dot={mapped.dot} tone={mapped.tone}>
      {children}
    </UiBadge>
  );
}

/** Hark UI toggle switch adapter. */
export function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return <UiSwitch checked={checked} disabled={disabled} label={label} onChange={onChange} />;
}

export function AppIcon({ app }: { app: Pick<AppDto, "iconUrl" | "name"> }) {
  return <Avatar image={app.iconUrl} name={app.name} shape="square" size="md" />;
}

export function PersonAvatar({
  person,
  size = "md",
}: {
  person: Pick<OncallPersonDto, "name" | "image">;
  size?: "xs" | "sm" | "md";
}) {
  return <Avatar image={person.image} name={person.name} size={size} />;
}

export function TeamMark({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  const mapped = size === "sm" ? "sm" : "md";
  return (
    <Avatar
      className={size === "lg" ? "size-11 text-body" : undefined}
      name={name || "Team"}
      shape="square"
      size={mapped}
    />
  );
}

/** Labelled form row. */
export function Field({
  label,
  hint,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-small font-medium text-fg">{label}</span>
      {children}
      {hint ? <span className="text-micro text-fg-muted">{hint}</span> : null}
    </div>
  );
}

/** Custom dark deboss Select popover (never native OS popup). */
export function Select({
  className = "",
  compact = false,
  value,
  defaultValue,
  onChange,
  disabled,
  children,
  id,
  name,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: React.SelectHTMLAttributes<HTMLSelectElement> & { compact?: boolean }) {
  return (
    <UiSelect
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn("w-full", className)}
      defaultValue={defaultValue !== undefined ? String(defaultValue) : undefined}
      disabled={disabled}
      id={id}
      name={name}
      onChange={
        onChange
          ? (event) => onChange(event as unknown as React.ChangeEvent<HTMLSelectElement>)
          : undefined
      }
      size={compact ? "sm" : "md"}
      value={value !== undefined ? String(value) : undefined}
    >
      {children}
    </UiSelect>
  );
}

/** Sliding debossed segmented control. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return <SegmentedControl label={label} onChange={onChange} options={options} value={value} />;
}

/** Dialog shell backed by `ui/Dialog`. */
export function Modal({
  title,
  description,
  busy = false,
  wide = false,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  busy?: boolean;
  wide?: boolean;
  onClose: () => void;
  onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog
      busy={busy}
      description={description}
      onClose={onClose}
      open
      size={wide ? "lg" : "md"}
      title={title}
    >
      {onSubmit ? <form onSubmit={onSubmit}>{children}</form> : children}
    </Dialog>
  );
}

const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const shiftFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

export function relativeFuture(iso: string): string {
  const diff = Date.parse(iso) - Date.now();
  if (diff <= 0) return "now";
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return "in under a minute";
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `in ${days} d`;
  return dateTimeFormat.format(new Date(iso));
}

export function formatDateTime(iso: string): string {
  return dateTimeFormat.format(new Date(iso));
}

export function formatTimeOrDate(iso: string): string {
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay ? timeFormat.format(date) : shiftFormat.format(date);
}

/** Screen title row aligned to the same coordinates as `ui/PageHeader`. */
export function PageHeader({
  title,
  description,
  actions,
  back,
  eyebrow,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  back?: { to: string; label: string };
  eyebrow?: React.ReactNode;
}) {
  return (
    <header className="pt-2 pb-6">
      {back ? (
        <Link
          className="group mb-3 inline-flex items-center gap-1.5 text-small text-fg-muted t-quick hover:text-fg"
          to={back.to}
        >
          <span
            aria-hidden="true"
            className="inline-block transition-transform group-hover:-translate-x-0.5"
          >
            ←
          </span>
          {back.label}
        </Link>
      ) : null}
      {eyebrow ? <div className="mb-2 flex flex-wrap items-center gap-2">{eyebrow}</div> : null}
      <div className="flex min-h-[3.25rem] flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-title font-medium text-fg">{title}</h1>
          {description ? (
            <p className="mt-1 max-w-[44rem] text-body text-fg-muted">{description}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}

export function SectionTitle({
  id,
  title,
  hint,
  action,
}: {
  id?: string;
  title: React.ReactNode;
  hint?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
      <div className="min-w-0">
        <h2 className="text-[15px] leading-5 font-medium text-fg" id={id}>
          {title}
        </h2>
        {hint ? <p className="mt-0.5 text-small text-fg-muted">{hint}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function PersonStack({
  people,
  max = 4,
}: {
  people: Pick<OncallPersonDto, "userId" | "name" | "image">[];
  max?: number;
}) {
  return <AvatarStack max={max} people={people} size="sm" />;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

export function nameList(names: string[], max = 3): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0] ?? "";
  if (names.length <= max) {
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }
  return `${names.slice(0, max - 1).join(", ")} and ${names.length - (max - 1)} more`;
}

export function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days} d` : `${days} d ${hours % 24} h`;
}

export function useNarrowScreen(): boolean {
  const query = "(max-width: 639px)";
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setNarrow(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return narrow;
}
