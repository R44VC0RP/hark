import {
  cloneElement,
  type InputHTMLAttributes,
  isValidElement,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
  useId,
} from "react";
import { cn } from "./cn";
import { Select } from "./Select";

/**
 * The edge, fill, text and focus every text field starts from. The shape and
 * size of the field itself are added beside it.
 */
export const inputStyles =
  "raised w-full rounded-control text-fg outline-none placeholder:text-fg-muted t-quick focus:border-edge-focus disabled:cursor-default disabled:text-fg-disabled";

/** sm for a dense row or a toolbar; md on a form. */
const SIZE = {
  sm: "h-8 px-2.5 text-small",
  md: "h-9 px-3 text-[16px] sm:text-body",
};

/** The label row: the name, and "Optional" beside it when it may be left empty. */
const LABEL_STYLES = "flex items-baseline gap-1.5 text-small font-medium text-fg";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: "sm" | "md";
  /** Sets the value in the code face, for keys, URLs and other literal text. */
  mono?: boolean;
  /** A red edge and `aria-invalid`, for a value the form has rejected. */
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
}

/** A single-line text field. */
export function Input({
  size = "md",
  mono = false,
  invalid = false,
  className,
  ref,
  ...props
}: InputProps) {
  return (
    <input
      {...props}
      aria-invalid={invalid || undefined}
      className={cn(
        inputStyles,
        SIZE[size],
        mono && "font-mono text-small",
        invalid && "border-critical",
        className,
      )}
      ref={ref}
    />
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Sets the value in the code face, for keys, URLs and other literal text. */
  mono?: boolean;
  /** A red edge and `aria-invalid`, for a value the form has rejected. */
  invalid?: boolean;
  ref?: Ref<HTMLTextAreaElement>;
}

/** A multi-line text field, resized by its corner. */
export function Textarea({
  mono = false,
  invalid = false,
  className,
  ref,
  ...props
}: TextareaProps) {
  return (
    <textarea
      {...props}
      aria-invalid={invalid || undefined}
      className={cn(
        inputStyles,
        "min-h-[84px] resize-y px-3 py-2 text-[16px] sm:text-body",
        mono && "font-mono text-small",
        invalid && "border-critical",
        className,
      )}
      ref={ref}
    />
  );
}

export interface FieldProps {
  label: string;
  /** The id of the control, so clicking the label focuses it. */
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  /** Keeps the message line's height when there is no hint or error to show. */
  reserveMessage?: boolean;
  /** Marks the label "Optional". */
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

interface FieldControlProps {
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

function isLabelableControl(type: unknown): boolean {
  return (
    type === Input ||
    type === Textarea ||
    type === Select ||
    type === "input" ||
    type === "textarea" ||
    type === "select"
  );
}

/**
 * A label, a control, and one quiet line beneath it: the hint, or the error
 * that replaces it. With `reserveMessage`, that line keeps its height even when
 * empty, so a validation error moves nothing.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  reserveMessage = false,
  optional = false,
  className,
  children,
}: FieldProps) {
  const generatedId = useId();
  const labelId = `${generatedId}-label`;
  const messageId = error || hint ? `${generatedId}-message` : undefined;

  const labelableChild =
    isValidElement<FieldControlProps>(children) && isLabelableControl(children.type)
      ? children
      : null;

  const resolvedFor =
    htmlFor ?? labelableChild?.props.id ?? (labelableChild ? generatedId : undefined);

  let renderedChild = children;
  if (labelableChild) {
    const patch: Partial<FieldControlProps> = {};
    if (!labelableChild.props.id && resolvedFor) {
      patch.id = resolvedFor;
    }
    if (
      labelableChild.type === Select &&
      !labelableChild.props["aria-label"] &&
      !labelableChild.props["aria-labelledby"]
    ) {
      patch["aria-labelledby"] = labelId;
    }
    if (messageId) {
      const existing = labelableChild.props["aria-describedby"];
      const tokens = existing ? existing.split(/\s+/).filter(Boolean) : [];
      if (!tokens.includes(messageId)) {
        patch["aria-describedby"] = [...tokens, messageId].join(" ");
      }
    }
    if (Object.keys(patch).length > 0) {
      renderedChild = cloneElement(labelableChild, patch);
    }
  }

  const labelText = (
    <>
      {label}
      {optional ? <span className="text-fg-muted">Optional</span> : null}
    </>
  );

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {resolvedFor ? (
        <label className={LABEL_STYLES} htmlFor={resolvedFor} id={labelId}>
          {labelText}
        </label>
      ) : (
        <span className={LABEL_STYLES}>{labelText}</span>
      )}
      {renderedChild}
      {error ? (
        <p className="min-h-4 text-micro text-critical-fg" id={messageId} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="min-h-4 text-micro text-fg-muted" id={messageId}>
          {hint}
        </p>
      ) : reserveMessage ? (
        <p aria-hidden="true" className="min-h-4 text-micro">
          &nbsp;
        </p>
      ) : null}
    </div>
  );
}

/** A quiet error line for a form, below the fields it concerns. */
export function FormError({
  message,
  className,
}: {
  message: string | null | undefined;
  className?: string;
}) {
  if (!message) return null;
  return (
    <p className={cn("text-small text-critical-fg", className)} role="alert">
      {message}
    </p>
  );
}
