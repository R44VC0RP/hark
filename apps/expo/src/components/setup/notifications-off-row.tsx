import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";
import { Linking } from "react-native";
import { registerThisDevice } from "../../lib/account";
import { deviceNoun } from "../../lib/layout";
import { useDeviceReadiness } from "../../lib/setup";
import { Section } from "../../ui/list";
import { StepRow } from "./step-row";

/**
 * The top of the Inbox while this device can't be notified: notifications
 * were denied (the person chose "Continue Without Notifications" in Set Up)
 * or turned off later in iOS Settings. Once they are back on, it registers
 * the device by itself and goes away, so nobody has to find Set Up again.
 */
export function NotificationsOffRow() {
  const [readiness, refresh] = useDeviceReadiness();
  const registering = useRef(false);

  useEffect(() => {
    if (!readiness || registering.current) return;
    if (readiness.notifications === "granted" && !readiness.registered) {
      registering.current = true;
      void registerThisDevice()
        .catch(() => {})
        .finally(() => {
          registering.current = false;
          void refresh();
        });
    }
  }, [readiness, refresh]);

  if (!Device.isDevice || !readiness || readiness.notifications === "granted") return null;

  const allow = async () => {
    await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    await refresh();
  };

  return (
    <Section>
      <StepRow
        action={
          readiness.notifications === "denied"
            ? { title: "Open Settings", onPress: () => void Linking.openSettings() }
            : { title: "Allow", onPress: () => void allow() }
        }
        done={false}
        subtitle={`Pages and webhooks can’t reach this ${deviceNoun}.`}
        symbol="bell.slash"
        title="Notifications Are Off"
      />
    </Section>
  );
}
