import type { CSSProperties, ReactNode } from "react";

/** The real iOS status-bar glyphs: signal, Wi-Fi and battery. */
function StatusBarIcons() {
  return (
    <svg aria-hidden="true" fill="currentColor" height="19" viewBox="0 0 82 22" width="72">
      <path d="M3.7 13H2.5a1 1 0 0 0-1 1v2.5a1 1 0 0 0 1 1h1.2a1 1 0 0 0 1-1V14a1 1 0 0 0-1-1m5.2-2.5H7.7a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h1.2a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1M14.1 8h-1.2a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h1.2a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1m5.2-2.5h-1.2a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h1.2a1 1 0 0 0 1-1v-10a1 1 0 0 0-1-1" />
      <path
        clipRule="evenodd"
        d="M36.57 7.8c2.49 0 4.88.92 6.68 2.58.14.13.36.12.49 0l1.3-1.27a.34.34 0 0 0 0-.5 12.55 12.55 0 0 0-16.93 0 .34.34 0 0 0 0 .5l1.3 1.26c.13.13.34.14.48 0a10 10 0 0 1 6.68-2.57m0 4.22a5.4 5.4 0 0 1 3.67 1.44c.14.13.35.13.48 0l1.3-1.33a.37.37 0 0 0-.01-.52 7.9 7.9 0 0 0-10.88 0 .37.37 0 0 0 0 .52l1.29 1.32c.13.14.34.14.48 0 1-.92 2.31-1.43 3.67-1.43m2.52 2.8q0 .15-.1.28l-2.18 2.45a.3.3 0 0 1-.24.11.3.3 0 0 1-.24-.1l-2.18-2.46a.43.43 0 0 1 .01-.56 3.44 3.44 0 0 1 4.82 0 .4.4 0 0 1 .11.28"
        fillRule="evenodd"
      />
      {/* iOS 26: a solid capsule (no outline ring) and a small terminal. */}
      <rect height="13" rx="4.3" width="25.6" x="52.5" y="5" />
      <path d="M78.9 9.6v3.8a1.9 1.9 0 0 0 1-1.9 1.9 1.9 0 0 0-1-1.9" />
    </svg>
  );
}

/**
 * An iPhone 17 Pro, drawn in points from Apple's dimensional drawing
 * (71.85 × 150.01 mm body, 66.57 × 144.73 mm display = 6.04 pt/mm), then
 * scaled to fit. The display sits 16 pt (2.64 mm) inside the body on every
 * side, and the corners are concentric (display 62.5 pt, body 78.5 pt).
 */
export const SCREEN_W = 402;
export const SCREEN_H = 874;
const BEZEL = 16;
export const PHONE_W = SCREEN_W + BEZEL * 2;
export const PHONE_H = SCREEN_H + BEZEL * 2;

/**
 * The body: a metal frame band (7 pt seen from the front), the black glass
 * border, the display, and the side buttons at their drawn positions
 * (Action and volume on the left; side button and Camera Control on the right).
 */
export function PhoneFrame({
  scale,
  cropped = false,
  children,
}: {
  scale: number;
  /** Only the top shows, so content sits under the clock instead of at the bottom. */
  cropped?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="relative"
      style={{ width: PHONE_W * scale, height: PHONE_H * scale } satisfies CSSProperties}
    >
      <div
        className={`hark-phone ${cropped ? "is-cropped" : ""}`}
        style={{ width: PHONE_W, height: PHONE_H, transform: `scale(${scale})` }}
      >
        <span className="hark-phone-btn is-action" />
        <span className="hark-phone-btn is-vol-up" />
        <span className="hark-phone-btn is-vol-down" />
        <span className="hark-phone-btn is-side" />
        <span className="hark-phone-btn is-camera" />
        <div className="hark-phone-glass" />
        <div className="hark-phone-screen">
          {children}
          <div className="hark-phone-home" />
        </div>
      </div>
    </div>
  );
}

/** Hark's deep green with soft mint light: the wallpaper on every screen. */
export function Wallpaper() {
  return <div className="hark-wallpaper" />;
}

/**
 * The status bar stays put while screens change under it. The Lock Screen
 * shows no time there (the big clock does); apps show it. It turns dark over
 * light app content, as iOS does.
 */
export function StatusBar({ time = false, dark = false }: { time?: boolean; dark?: boolean }) {
  return (
    <div className={`hark-phone-status ${dark ? "is-dark" : ""}`}>
      <span className={`hark-phone-status-time ${time ? "" : "is-hidden"}`}>9:41</span>
      <StatusBarIcons />
    </div>
  );
}

export type IslandMode = "idle" | "compact" | "expanded";

/**
 * The Dynamic Island: one black pill that grows from idle to a compact
 * activity (leading + trailing) or the expanded view.
 */
export function Island({
  mode,
  leading,
  trailing,
  expanded,
}: {
  mode: IslandMode;
  leading?: ReactNode;
  trailing?: ReactNode;
  expanded?: ReactNode;
}) {
  return (
    <div className={`hark-dyn-island is-${mode}`}>
      <div className="hark-dyn-compact">
        <span>{leading}</span>
        <span>{trailing}</span>
      </div>
      <div className="hark-dyn-expanded">{expanded}</div>
    </div>
  );
}

/**
 * The bevel on the Lock Screen's glass clock: light from the upper left
 * catches each glyph's rounded edge (specular lighting on its blurred
 * outline), added over the translucent fill.
 */
function ClockGlass() {
  return (
    <svg aria-hidden="true" className="hark-clock-defs" height="0" width="0">
      <filter colorInterpolationFilters="sRGB" id="hark-clock-glass">
        <feGaussianBlur in="SourceAlpha" result="soft" stdDeviation="2" />
        <feSpecularLighting
          in="soft"
          lightingColor="#ffffff"
          result="light"
          specularConstant="1.1"
          specularExponent="22"
          surfaceScale="3"
        >
          <feDistantLight azimuth="235" elevation="38" />
        </feSpecularLighting>
        <feComposite in="light" in2="SourceAlpha" operator="in" result="rim" />
        <feComposite
          in="SourceGraphic"
          in2="rim"
          k2="1"
          k3="1.1"
          operator="arithmetic"
          result="lit"
        />
        <feDropShadow dx="0" dy="2" floodColor="#00140e" floodOpacity="0.35" stdDeviation="3" />
      </filter>
    </svg>
  );
}

/**
 * The iOS 27 Lock Screen, measured from the iPhone 17 Pro simulator: a short
 * date over a large glass clock, and notifications low on the screen. The
 * status bar and Dynamic Island sit above it, so it can slide away to unlock.
 * `dimmed` is the blur behind a pressed-and-held notification.
 */
export function LockScreen({
  children,
  className = "",
  date = "Tue Oct 27",
  dimmed = false,
}: {
  children?: ReactNode;
  className?: string;
  /** The short date over the clock. */
  date?: string;
  dimmed?: boolean;
}) {
  return (
    <div className={`hark-lock ${className}`}>
      <Wallpaper />
      <ClockGlass />
      <div className="hark-lock-head">
        <div className="hark-lock-date">{date}</div>
        <div className="hark-lock-clock">9:41</div>
      </div>
      <div className={`hark-lock-dim ${dimmed ? "is-on" : ""}`} />
      <div className="hark-lock-list">{children}</div>
    </div>
  );
}

export type Avatar = { text: string; bg: string } | { img: string };

/**
 * An iOS notification, measured from a real Hark push on the iPhone 17 Pro
 * simulator: a glass platter, a 38 pt icon, a 15 pt semibold title, an
 * optional subtitle, and up to four lines of body. With an `avatar` it is a
 * communication notification (sender picture with the small Hark icon);
 * without one it shows the Hark app icon. `stacked` draws the edges of older
 * notifications from the same app peeking out below.
 */
export function PhoneNote({
  avatar,
  title,
  subtitle,
  time = "now",
  body,
  stacked = 0,
  className = "",
}: {
  avatar?: Avatar;
  title: string;
  subtitle?: string;
  time?: string;
  body: ReactNode;
  stacked?: number;
  className?: string;
}) {
  return (
    <div className={`hark-ios-note-wrap ${className}`}>
      {stacked > 1 ? <div aria-hidden="true" className="hark-ios-note-layer is-second" /> : null}
      {stacked > 0 ? <div aria-hidden="true" className="hark-ios-note-layer is-first" /> : null}
      <div className="hark-ios-note">
        <div className="hark-ios-note-icon">
          {avatar ? (
            <>
              {"img" in avatar ? (
                <div className="hark-ios-note-avatar">
                  <img alt="" src={avatar.img} />
                </div>
              ) : (
                <div className="hark-ios-note-avatar" style={{ background: avatar.bg }}>
                  {avatar.text}
                </div>
              )}
              <span className="hark-ios-note-badge" />
            </>
          ) : (
            <span className="hark-ios-note-app" />
          )}
        </div>
        <div className="hark-ios-note-content">
          <div className="hark-ios-note-row">
            <span className="hark-ios-note-title">{title}</span>
            <time>{time}</time>
          </div>
          {subtitle ? <div className="hark-ios-note-subtitle">{subtitle}</div> : null}
          <div className="hark-ios-note-body">{body}</div>
        </div>
      </div>
    </div>
  );
}

/** The menu iOS shows under a pressed-and-held notification. */
export function NoteActions({
  actions,
  tapped,
}: {
  actions: { label: string; destructive?: boolean }[];
  tapped?: string;
}) {
  return (
    <div className="hark-ios-actions">
      {actions.map((action) => (
        <div
          className={`hark-ios-action ${action.destructive ? "is-destructive" : ""} ${
            tapped === action.label ? "is-tapped" : ""
          }`}
          key={action.label}
        >
          {action.label}
          {tapped === action.label ? <i aria-hidden="true" className="hark-note-tap" /> : null}
        </div>
      ))}
    </div>
  );
}

/** A fingertip press, drawn where the visitor would tap. */
export function Tap({ style }: { style: CSSProperties }) {
  return <span className="hark-tap" style={style} />;
}
