import { useState } from "react";
import { cn } from "./cn";

type AvatarSize = "xs" | "sm" | "md";
type AvatarShape = "circle" | "square";

const SIZE: Record<AvatarSize, { box: string; square: string; px: number }> = {
  xs: { box: "size-5 text-micro", square: "rounded-inner", px: 20 },
  sm: { box: "size-6 text-micro", square: "rounded-inner", px: 24 },
  md: { box: "size-9 text-small", square: "rounded-control", px: 36 },
};

/** Classes for a button whose whole face is an avatar, such as the account button. */
export const avatarButtonStyles =
  "grid shrink-0 cursor-pointer place-items-center rounded-full t-quick";

/** A name reduced to one or two letters: the first letter of the first and last words. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!first || !last) return "?";
  return (first.slice(0, 1) + (parts.length > 1 ? last.slice(0, 1) : "")).toUpperCase();
}

/**
 * A person's photo, or their initials on a control. Round by default; the square
 * shape is for a team or workspace mark.
 */
export function Avatar({
  name,
  image,
  size = "sm",
  shape = "circle",
  className,
}: {
  name: string;
  image?: string | null;
  size?: AvatarSize;
  shape?: AvatarShape;
  className?: string;
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const { box, square, px } = SIZE[size];
  const rounded = shape === "circle" ? "rounded-full" : square;

  if (image && failedImage !== image) {
    return (
      <img
        alt=""
        className={cn(box, rounded, "shrink-0 border border-edge-strong object-cover", className)}
        decoding="async"
        height={px}
        loading="lazy"
        onError={() => setFailedImage(image)}
        src={image}
        width={px}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        box,
        rounded,
        "grid shrink-0 place-items-center border border-edge-strong bg-control font-medium text-fg-muted select-none",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

/** Several people as overlapping avatars, with a count of the ones not shown. */
export function AvatarStack({
  people,
  max = 3,
  size = "sm",
  className,
}: {
  people: Array<{ name: string; image?: string | null }>;
  /** How many avatars are shown before the count. */
  max?: number;
  size?: "xs" | "sm";
  className?: string;
}) {
  if (people.length === 0) return null;

  const shown = people.slice(0, max);
  const extra = people.length - shown.length;

  return (
    <div
      aria-label={people.map((person) => person.name).join(", ")}
      className={cn("inline-flex items-center", className)}
      role="img"
    >
      <div className="-space-x-1 flex items-center">
        {shown.map((person, index) => (
          <Avatar
            className="ring-2 ring-well"
            image={person.image}
            // biome-ignore lint/suspicious/noArrayIndexKey: a stack is positional
            key={index}
            name={person.name}
            size={size}
          />
        ))}
      </div>
      {extra > 0 ? (
        <span className="pl-2.5 text-small text-fg-muted tabular-nums">+{extra}</span>
      ) : null}
    </div>
  );
}
