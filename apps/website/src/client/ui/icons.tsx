import type { SVGProps } from "react";
import { cn } from "./cn";

/** The few glyphs the components themselves need. All 16px, drawn at 1.5 stroke. */
type IconProps = SVGProps<SVGSVGElement>;

function Icon({
  name,
  className,
  children,
  ...props
}: IconProps & {
  name: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={cn("hi shrink-0", name, className)}
      fill="none"
      height="16"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
      width="16"
      {...props}
    >
      {children}
    </svg>
  );
}

export const SearchIcon = (props: IconProps) => (
  <Icon name="hi-search" {...props}>
    <g className="hi-search-glass">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </g>
  </Icon>
);

export const CheckIcon = (props: IconProps) => (
  <Icon name="hi-check" {...props}>
    <g className="hi-check-wrap">
      <path className="hi-check-path" d="m3.5 8.5 3 3 6-7" pathLength={1} />
    </g>
  </Icon>
);

export const ChevronRightIcon = (props: IconProps) => (
  <Icon name="hi-chevron-right" {...props}>
    <path className="hi-chevron-right-path" d="m6 3.5 4.5 4.5L6 12.5" />
  </Icon>
);

export const ChevronDownIcon = (props: IconProps) => (
  <Icon name="hi-chevron-down" {...props}>
    <g className="hi-chevron-down-flip">
      <path className="hi-chevron-down-path" d="m3.5 6 4.5 4.5L12.5 6" />
    </g>
  </Icon>
);

export const ChevronUpDownIcon = (props: IconProps) => (
  <Icon name="hi-chevron-up-down" {...props}>
    <path className="hi-chev-up" d="m5 6 3-3 3 3" />
    <path className="hi-chev-down" d="m5 10 3 3 3-3" />
  </Icon>
);

export const SidebarIcon = (props: IconProps) => (
  <Icon name="hi-sidebar" {...props}>
    <rect height="11" rx="2" width="12" x="2" y="2.5" />
    <g className="hi-sidebar-rail-state">
      <path className="hi-sidebar-rail" d="M6 2.5v11" />
    </g>
  </Icon>
);

export const CloseIcon = (props: IconProps) => (
  <Icon name="hi-close" {...props}>
    <g className="hi-turn">
      <path d="m4 4 8 8" />
      <path d="M12 4l-8 8" />
    </g>
  </Icon>
);

export const ArrowUpRightIcon = (props: IconProps) => (
  <Icon name="hi-arrow-up-right" {...props}>
    <g className="hi-arrow-ne">
      <path d="M5 11 11 5" />
      <path d="M6 5h5v5" />
    </g>
  </Icon>
);
