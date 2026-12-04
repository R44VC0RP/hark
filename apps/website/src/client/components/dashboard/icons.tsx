/** 16px line icons for the dashboard navigation. Decorative: the label beside each one names it. */

function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 16 16"
    >
      {children}
    </svg>
  );
}

/** Now: a pulse line. */
export function NowIcon() {
  return (
    <Svg>
      <path d="M1.5 8.5h2.8l1.7-4.5 3 8 1.7-3.5h3.8" />
    </Svg>
  );
}

/** Pages: a ringing bell. */
export function PagesIcon() {
  return (
    <Svg>
      <path d="M4 11V7.2a4 4 0 0 1 8 0V11l1 1.5H3L4 11Z" />
      <path d="M6.7 14a1.4 1.4 0 0 0 2.6 0" />
    </Svg>
  );
}

/** On call: a calendar. */
export function OncallIcon() {
  return (
    <Svg>
      <rect height="10.5" rx="2" width="11" x="2.5" y="3.5" />
      <path d="M2.5 6.8h11M5.5 2v2.5M10.5 2v2.5" />
    </Svg>
  );
}

/** Sources: an arrow coming into a box. */
export function SourcesIcon() {
  return (
    <Svg>
      <path d="M9 2.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H9" />
      <path d="M2 8h7.5M7 5.2 9.8 8 7 10.8" />
    </Svg>
  );
}

/** People: two heads. */
export function PeopleIcon() {
  return (
    <Svg>
      <circle cx="6" cy="5.5" r="2.3" />
      <path d="M1.8 13c.4-2.2 2-3.5 4.2-3.5s3.8 1.3 4.2 3.5" />
      <path d="M10.5 3.4a2.2 2.2 0 0 1 0 4.2M12.2 9.9c1.1.5 1.8 1.6 2 3.1" />
    </Svg>
  );
}

/** Apps: a 2 by 2 grid. */
export function AppsIcon() {
  return (
    <Svg>
      <rect height="4.5" rx="1.2" width="4.5" x="2.5" y="2.5" />
      <rect height="4.5" rx="1.2" width="4.5" x="9" y="2.5" />
      <rect height="4.5" rx="1.2" width="4.5" x="2.5" y="9" />
      <rect height="4.5" rx="1.2" width="4.5" x="9" y="9" />
    </Svg>
  );
}

/** Settings: two sliders. */
export function SettingsIcon() {
  return (
    <Svg>
      <path d="M2 5h6.5M12 5h2M2 11h2M7.5 11H14" />
      <circle cx="10.2" cy="5" r="1.7" />
      <circle cx="5.7" cy="11" r="1.7" />
    </Svg>
  );
}

/** Home: a house. */
export function HomeIcon() {
  return (
    <Svg>
      <path d="M2.5 7.2 8 2.5l5.5 4.7V13a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V7.2Z" />
      <path d="M6.5 13.8v-3.6h3v3.6" />
    </Svg>
  );
}

/** Notifications: a speech bubble. */
export function NotificationsIcon() {
  return (
    <Svg>
      <path d="M2.5 4.5A1.5 1.5 0 0 1 4 3h8a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 12 11H7.5L4.5 13.5V11H4a1.5 1.5 0 0 1-1.5-1.5v-5Z" />
    </Svg>
  );
}

/** Agents: a terminal prompt. */
export function AgentsIcon() {
  return (
    <Svg>
      <rect height="11" rx="2" width="13" x="1.5" y="2.5" />
      <path d="m4.5 6 2 2-2 2M8.5 10h3" />
    </Svg>
  );
}

/** Devices: a phone. */
export function DevicesIcon() {
  return (
    <Svg>
      <rect height="13" rx="2" width="7.5" x="4.25" y="1.5" />
      <path d="M7 12h2" />
    </Svg>
  );
}

/** Docs: an open book. */
export function DocsIcon() {
  return (
    <Svg>
      <path d="M8 4.2C6.8 3.3 5 3 2.5 3v9c2.5 0 4.3.3 5.5 1.2 1.2-.9 3-1.2 5.5-1.2V3c-2.5 0-4.3.3-5.5 1.2ZM8 4.2v9" />
    </Svg>
  );
}

export function ChevronUpDownIcon() {
  return (
    <Svg>
      <path d="m5 6.2 3-3 3 3M5 9.8l3 3 3-3" />
    </Svg>
  );
}

export function CheckIcon() {
  return (
    <Svg>
      <path d="m3 8.5 3.1 3L13 4.8" />
    </Svg>
  );
}

export function PlusIcon() {
  return (
    <Svg>
      <path d="M8 3v10M3 8h10" />
    </Svg>
  );
}

export function ClockIcon() {
  return (
    <Svg>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 4.8V8l2.2 1.4" />
    </Svg>
  );
}

export function ExternalIcon() {
  return (
    <Svg>
      <path d="M6.5 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5M9.5 2.5h4v4M13.2 2.8 7.5 8.5" />
    </Svg>
  );
}

export function RepeatIcon() {
  return (
    <Svg>
      <path d="M3 7.5V6.8A2.3 2.3 0 0 1 5.3 4.5h7.2M10.5 2.5l2 2-2 2M13 8.5v.7a2.3 2.3 0 0 1-2.3 2.3H3.5M5.5 13.5l-2-2 2-2" />
    </Svg>
  );
}
