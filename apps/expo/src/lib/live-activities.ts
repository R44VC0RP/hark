import { LIVE_ACTIVITY_SCHEMA_VERSION } from "@hark/contracts";
import * as SecureStore from "expo-secure-store";
import { addPushToStartTokenListener, type LiveActivity } from "expo-widgets";
import { AppState, Platform } from "react-native";
import HarkAgentActivity from "../widgets/HarkAgentActivity";
import { api } from "./api";
import { DEVICE_ID_KEY } from "./interactions";

type Subscription = { remove(): void };

let consumers = 0;
let pushToStartSubscription: Subscription | null = null;
let instanceSubscriptions: Subscription[] = [];
let appStateSubscription: Subscription | null = null;

function environment(): "sandbox" | "production" {
  const configured = process.env.EXPO_PUBLIC_APNS_ENVIRONMENT;
  if (configured === "production" || configured === "sandbox") return configured;
  return __DEV__ ? "sandbox" : "production";
}

async function deviceId(known?: string): Promise<string | null> {
  return known ?? SecureStore.getItemAsync(DEVICE_ID_KEY);
}

async function uploadUpdateToken(
  updateToken: string,
  knownDeviceId?: string,
  nativeActivityId?: string,
): Promise<void> {
  const id = await deviceId(knownDeviceId);
  if (!id) return;
  await api
    .registerLiveActivityUpdateToken({
      deviceId: id,
      updateToken,
      ...(nativeActivityId ? { nativeActivityId } : {}),
      environment: environment(),
      schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
    })
    .catch(() => undefined);
}

/**
 * expo-widgets 57.0.6 keeps this native SharedObject as a normal runtime property even though its
 * TypeScript declaration marks it private. Keep this SDK-pinned escape hatch isolated and guarded.
 */
export function nativeActivityId(instance: LiveActivity): string | null {
  const native = (instance as unknown as { nativeLiveActivity?: unknown }).nativeLiveActivity;
  if (!native || typeof native !== "object" || !("id" in native)) return null;
  const id = (native as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

async function observeInstance(
  instance: LiveActivity,
  knownDeviceId: string,
  allowUnassociatedUpload: boolean,
): Promise<void> {
  const activityId = nativeActivityId(instance);
  const token = await instance.getPushToken().catch(() => null);
  if (token && (activityId || allowUnassociatedUpload)) {
    await uploadUpdateToken(token, knownDeviceId, activityId ?? undefined);
  }
  instanceSubscriptions.push(
    instance.addPushTokenListener((event) => {
      void uploadUpdateToken(event.pushToken, knownDeviceId, event.activityId);
    }),
  );
}

function resetInstanceSubscriptions(): void {
  for (const subscription of instanceSubscriptions) subscription.remove();
  instanceSubscriptions = [];
}

function observePushToStart(knownDeviceId?: string): void {
  pushToStartSubscription?.remove();
  try {
    pushToStartSubscription = addPushToStartTokenListener((event) => {
      void (async () => {
        const id = await deviceId(knownDeviceId);
        if (!id) return;
        await api
          .registerLiveActivityPushToStartToken({
            deviceId: id,
            pushToStartToken: event.activityPushToStartToken,
            environment: environment(),
            schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
          })
          .catch(() => undefined);
      })();
    });
  } catch {
    pushToStartSubscription = null;
  }
}

export async function syncLiveActivityTokens(knownDeviceId?: string): Promise<void> {
  if (Platform.OS !== "ios") return;
  const id = await deviceId(knownDeviceId);
  if (!id) return;
  resetInstanceSubscriptions();
  let instances: ReturnType<typeof HarkAgentActivity.getInstances>;
  try {
    instances = HarkAgentActivity.getInstances();
  } catch {
    return;
  }
  const allowUnassociatedUpload = instances.length === 1;
  await Promise.all(
    instances.map((instance) => observeInstance(instance, id, allowUnassociatedUpload)),
  );
}

export function startLiveActivityTokenSync(): () => void {
  consumers += 1;
  if (Platform.OS === "ios" && !pushToStartSubscription) observePushToStart();
  if (Platform.OS === "ios" && !appStateSubscription) {
    appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncLiveActivityTokens();
    });
  }
  void syncLiveActivityTokens();
  return () => {
    consumers = Math.max(0, consumers - 1);
    if (consumers > 0) return;
    pushToStartSubscription?.remove();
    pushToStartSubscription = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
    resetInstanceSubscriptions();
  };
}

/** Ends every active Live Activity immediately (sign-out and account deletion). */
export async function endLiveActivities(): Promise<void> {
  if (Platform.OS !== "ios") return;
  resetInstanceSubscriptions();
  let instances: ReturnType<typeof HarkAgentActivity.getInstances>;
  try {
    instances = HarkAgentActivity.getInstances();
  } catch {
    return;
  }
  await Promise.all(instances.map((instance) => instance.end("immediate").catch(() => {})));
}

/** Re-subscribing makes the native module emit its current push-to-start token after registration. */
export function refreshLiveActivityTokenSync(knownDeviceId: string): void {
  if (Platform.OS !== "ios") return;
  observePushToStart(knownDeviceId);
  void syncLiveActivityTokens(knownDeviceId);
}
