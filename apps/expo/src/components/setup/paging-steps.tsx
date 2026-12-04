import type { CriticalAlertState } from "@hark/contracts";
import { useState } from "react";
import { Linking } from "react-native";
import { requestCriticalAlerts } from "../../lib/critical-alerts";
import { formatClock } from "../../lib/dates";
import { deviceNoun, isPad } from "../../lib/layout";
import type { TestPageStatus } from "../../lib/test-page";
import { StepRow } from "./step-row";

/**
 * Asks for Critical Alerts as a setup step, for people a team can page. The
 * row is the explanation iOS's prompt doesn't give; Allow shows the prompt
 * at once. A denial never blocks setup: pages still ring, only not on silent.
 */
export function CriticalAlertsStep({
  state,
  blocked,
  onChange,
}: {
  state: CriticalAlertState | null;
  /** Notifications aren't on yet: iOS would not show the prompt. */
  blocked: boolean;
  onChange: (state: CriticalAlertState) => void;
}) {
  const [asking, setAsking] = useState(false);
  const allow = async () => {
    setAsking(true);
    try {
      onChange(await requestCriticalAlerts());
    } finally {
      setAsking(false);
    }
  };
  const subtitle =
    state === "authorized"
      ? isPad
        ? "On. Pages ring even when muted or in a Focus."
        : "On. Pages ring through silent mode."
      : state === "denied"
        ? isPad
          ? "Off. Pages still ring, but not when muted or in a Focus."
          : "Off. Pages still ring, but not on silent."
        : isPad
          ? "Pages ring at full volume, even when muted or in a Focus."
          : "Pages ring at full volume, even on silent or in Sleep.";
  return (
    <StepRow
      action={
        state === "authorized"
          ? null
          : state === "denied"
            ? { title: "Open Settings", onPress: () => void Linking.openSettings() }
            : {
                title: "Allow",
                busy: asking,
                disabled: blocked || state === null,
                onPress: () => void allow(),
              }
      }
      blocked={blocked}
      done={state === "authorized"}
      subtitle={subtitle}
      symbol="bell.and.waves.left.and.right"
      title="Allow Critical Alerts"
    />
  );
}

/**
 * Send a Test Page: rings this person's devices with a real page that only
 * they get, and is done once they acknowledge it (from the notification or
 * the app). Test sends another; a double tap rings once (the server answers
 * the second with the same page).
 */
export function TestPageStep({
  status,
  blocked,
  onSend,
}: {
  status: TestPageStatus;
  /** Notifications aren't on yet: the page could not reach this device. */
  blocked: boolean;
  onSend: () => void;
}) {
  const subtitle =
    status.kind === "done"
      ? `Acknowledged at ${formatClock(status.at)}. You’re ready to be paged.`
      : status.kind === "ringing"
        ? "Ringing… Acknowledge it from the notification."
        : status.kind === "idle" && status.error
          ? status.error
          : `Rings this ${deviceNoun} with the page sound. Acknowledge it to finish.`;
  return (
    <StepRow
      action={
        status.kind === "done"
          ? null
          : {
              title: "Test",
              busy: status.kind === "sending",
              disabled: blocked,
              onPress: onSend,
            }
      }
      blocked={blocked}
      done={status.kind === "done"}
      subtitle={subtitle}
      symbol="speaker.wave.2"
      title="Send a Test Page"
    />
  );
}

/** Critical Alerts is decided once allowed or denied (or the build can't ask). */
export function criticalAlertsDecided(state: CriticalAlertState | null): boolean {
  return state !== null && state !== "notDetermined";
}
