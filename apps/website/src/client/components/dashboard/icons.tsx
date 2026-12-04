import type { SVGProps } from "react";
import { cn } from "../../ui/cn";

/** 16px line icons for the dashboard navigation. Decorative: the label beside each one names it. */
type IconProps = SVGProps<SVGSVGElement>;

function Svg({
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
      className={cn("hi size-4 shrink-0", name, className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 16 16"
      {...props}
    >
      {children}
    </svg>
  );
}

/** Now: a pulse line. */
export function NowIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-now" {...props}>
      <path className="hi-now-wave" d="M1.5 8.5h2.8l1.7-4.5 3 8 1.7-3.5h3.8" pathLength={1} />
    </Svg>
  );
}

/** Pages: a ringing bell. */
export function PagesIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-pages" {...props}>
      <path className="hi-bell-body" d="M4 11V7.2a4 4 0 0 1 8 0V11l1 1.5H3L4 11Z" />
      <path className="hi-bell-clapper" d="M6.7 14a1.4 1.4 0 0 0 2.6 0" />
    </Svg>
  );
}

/** On call: a calendar. */
export function OncallIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-oncall" {...props}>
      <g className="hi-oncall-body">
        <rect height="10.5" rx="2" width="11" x="2.5" y="3.5" />
        <path d="M2.5 6.8h11" />
      </g>
      <path d="M5.5 2v2.5" />
      <path d="M10.5 2v2.5" />
    </Svg>
  );
}

/** Sources: an arrow coming into a box. */
export function SourcesIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-sources" {...props}>
      <path d="M9 2.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H9" />
      <g className="hi-sources-arrow">
        <path d="M2 8h7.5" />
        <path d="M7 5.2 9.8 8 7 10.8" />
      </g>
    </Svg>
  );
}

/** People: two heads. */
export function PeopleIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-people" {...props}>
      <g className="hi-people-primary">
        <circle cx="6" cy="5.5" r="2.3" />
        <path d="M1.8 13c.4-2.2 2-3.5 4.2-3.5s3.8 1.3 4.2 3.5" />
      </g>
      <g className="hi-people-secondary">
        <path d="M10.5 3.4a2.2 2.2 0 0 1 0 4.2" />
        <path d="M12.2 9.9c1.1.5 1.8 1.6 2 3.1" />
      </g>
    </Svg>
  );
}

/** Apps: a 2 by 2 grid. */
export function AppsIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-apps" {...props}>
      <rect className="hi-apps-tl" height="4.5" rx="1.2" width="4.5" x="2.5" y="2.5" />
      <rect className="hi-apps-tr" height="4.5" rx="1.2" width="4.5" x="9" y="2.5" />
      <rect className="hi-apps-bl" height="4.5" rx="1.2" width="4.5" x="2.5" y="9" />
      <rect className="hi-apps-br" height="4.5" rx="1.2" width="4.5" x="9" y="9" />
    </Svg>
  );
}

/** Settings: two sliders. */
export function SettingsIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-settings" {...props}>
      <path className="hi-slider-shrink" d="M2 5H8.5" />
      <path className="hi-slider-grow" d="M14 5H10.4" />
      <path className="hi-slider-grow" d="M2 11H5.6" />
      <path className="hi-slider-shrink" d="M14 11H7.5" />
      <circle className="hi-slider-top" cx="10.2" cy="5" r="1.7" />
      <circle className="hi-slider-bot" cx="5.7" cy="11" r="1.7" />
    </Svg>
  );
}

/** Home: a house. */
export function HomeIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-home" {...props}>
      <g className="hi-home-wrap">
        <path d="M2.5 7.2 8 2.5l5.5 4.7V13a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V7.2Z" />
        <path className="hi-home-door" d="M6.5 13.8v-3.6h3v3.6" />
      </g>
    </Svg>
  );
}

/** Notifications: a speech bubble. */
export function NotificationsIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-notifications" {...props}>
      <path
        className="hi-bubble"
        d="M2.5 4.5A1.5 1.5 0 0 1 4 3h8a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 12 11H7.5L4.5 13.5V11H4a1.5 1.5 0 0 1-1.5-1.5v-5Z"
      />
    </Svg>
  );
}

/** Agents: a terminal prompt. */
export function AgentsIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-agents" {...props}>
      <rect height="11" rx="2" width="13" x="1.5" y="2.5" />
      <path className="hi-agents-prompt" d="m4.5 6 2 2-2 2" />
      <path className="hi-agents-cursor" d="M8.5 10h3" />
    </Svg>
  );
}

/** Devices: a phone. */
export function DevicesIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-devices" {...props}>
      <g className="hi-phone">
        <rect height="13" rx="2" width="7.5" x="4.25" y="1.5" />
        <path d="M7 12h2" />
      </g>
    </Svg>
  );
}

/** Docs: an open book. */
export function DocsIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-docs" {...props}>
      <path className="hi-docs-left" d="M8 4.2C6.8 3.3 5 3 2.5 3v9c2.5 0 4.3.3 5.5 1.2" />
      <path className="hi-docs-right" d="M8 4.2c1.2-.9 3-1.2 5.5-1.2v9c-2.5 0-4.3.3-5.5 1.2" />
      <path d="M8 4.2v9" />
    </Svg>
  );
}

export function ChevronUpDownIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-chevron-up-down" {...props}>
      <path className="hi-chev-up" d="m5 6.2 3-3 3 3" />
      <path className="hi-chev-down" d="m5 9.8 3 3 3-3" />
    </Svg>
  );
}

export function CheckIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-check" {...props}>
      <g className="hi-check-wrap">
        <path className="hi-check-path" d="m3 8.5 3.1 3L13 4.8" pathLength={1} />
      </g>
    </Svg>
  );
}

export function PlusIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-plus" {...props}>
      <g className="hi-turn">
        <path d="M8 3v10" />
        <path d="M3 8h10" />
      </g>
    </Svg>
  );
}

export function ClockIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-clock" {...props}>
      <circle cx="8" cy="8" r="5.8" />
      <path className="hi-clock-min" d="M8 8V4.8" />
      <path className="hi-clock-hour" d="M8 8l2.2 1.4" />
    </Svg>
  );
}

export function ExternalIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-external" {...props}>
      <path d="M6.5 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5" />
      <g className="hi-arrow-ne">
        <path d="M9.5 2.5h4v4" />
        <path d="M13.2 2.8 7.5 8.5" />
      </g>
    </Svg>
  );
}

export function RepeatIcon(props: IconProps = {}) {
  return (
    <Svg name="hi-repeat" {...props}>
      <g className="hi-repeat-spin">
        <path d="M3 7.5V6.8A2.3 2.3 0 0 1 5.3 4.5h7.2" />
        <path d="M10.5 2.5l2 2-2 2" />
        <path d="M13 8.5v.7a2.3 2.3 0 0 1-2.3 2.3H3.5" />
        <path d="M5.5 13.5l-2-2 2-2" />
      </g>
    </Svg>
  );
}
