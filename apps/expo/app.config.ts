import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Critical Alerts need an entitlement Apple grants on request. Apple assigned
 * it to the team and the `ceo.ryan.hark` App ID has the capability (December
 * 2026), so every EAS build profile sets `HARK_CRITICAL_ALERTS=1` (`env` in
 * eas.json). A build made without the flag leaves the entitlement out and the
 * app never offers the prompt.
 */
const criticalAlerts = process.env.HARK_CRITICAL_ALERTS === "1";

/**
 * Universal links for invites: `https://hark.fyi/join/<code>` opens the app
 * instead of Safari. Needs the Associated Domains capability on the
 * `ceo.ryan.hark` App ID and the site's apple-app-site-association file, so
 * it is off until `HARK_ASSOCIATED_DOMAINS=1` is set in eas.json. The app
 * accepts those links in every build (the invite page's Smart App Banner
 * hands them over too); this flag only adds the entitlement.
 */
const associatedDomains = process.env.HARK_ASSOCIATED_DOMAINS === "1";
const bundleIdentifier = process.env.HARK_IOS_BUNDLE_ID?.trim() || "ceo.ryan.hark";

const apiUrl = process.env.EXPO_PUBLIC_API_URL;
if (process.env.NODE_ENV === "production" && !/^https:\/\/[^/]/.test(apiUrl ?? "")) {
  throw new Error(
    `EXPO_PUBLIC_API_URL must be an https URL for a release bundle, got ${apiUrl ? `"${apiUrl}"` : "nothing"}. ` +
      "EAS builds read it from eas.json; set it in the environment of an Xcode archive.",
  );
}

export default ({ config: _config }: ConfigContext): ExpoConfig => ({
  name: "Sidetone",
  slug: "hark",
  version: "1.4.2",
  icon: "./assets/icon.png",
  scheme: ["sidetone", "hark"],
  orientation: "portrait",
  userInterfaceStyle: "light",
  platforms: ["ios"],
  ios: {
    bundleIdentifier,
    ...(process.env.HARK_IOS_BUILD_NUMBER
      ? { buildNumber: process.env.HARK_IOS_BUILD_NUMBER }
      : {}),
    // iOS 26 is the minimum: the app is built on the system's Liquid Glass
    // controls. The widget extension reads this value too (it links pods).
    deploymentTarget: "26.0",
    usesAppleSignIn: true,
    ...(associatedDomains
      ? {
          associatedDomains: [
            "applinks:sidetone.page",
            "applinks:www.sidetone.page",
            "applinks:hark.fyi",
            "applinks:www.hark.fyi",
            "applinks:hark.ryan.ceo",
          ],
        }
      : {}),
    icon: "./assets/icon.png",
    supportsTablet: true,
    // Communication Notifications + SiriKit. `aps-environment` is managed by
    // EAS capability sync but included so bare prebuilds get push entitlements.
    entitlements: {
      "aps-environment":
        process.env.EXPO_PUBLIC_APNS_ENVIRONMENT === "production" ? "production" : "development",
      "com.apple.developer.usernotifications.communication": true,
      // Without this, iOS delivers interruptionLevel "time-sensitive" pushes
      // (on-call pages) as ordinary alerts that Focus can silence.
      "com.apple.developer.usernotifications.time-sensitive": true,
      "com.apple.developer.siri": true,
      ...(criticalAlerts ? { "com.apple.developer.usernotifications.critical-alerts": true } : {}),
    },
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      NSUserActivityTypes: ["INSendMessageIntent"],
      // iPhone stays portrait; iPad turns with the device and runs in Split
      // View, Slide Over and Stage Manager, which need every orientation.
      "UISupportedInterfaceOrientations~ipad": [
        "UIInterfaceOrientationPortrait",
        "UIInterfaceOrientationPortraitUpsideDown",
        "UIInterfaceOrientationLandscapeLeft",
        "UIInterfaceOrientationLandscapeRight",
      ],
    },
  },
  plugins: [
    "./plugins/with-ios-scene-delegate",
    "expo-router",
    "expo-apple-authentication",
    "expo-secure-store",
    [
      "expo-alternate-app-icons",
      [
        {
          name: "Teal",
          ios: "./assets/app-icons/teal.png",
          android: {
            foregroundImage: "./assets/app-icons/teal.png",
            backgroundColor: "#09606B",
          },
        },
        {
          name: "Blue",
          ios: "./assets/app-icons/blue.png",
          android: {
            foregroundImage: "./assets/app-icons/blue.png",
            backgroundColor: "#245493",
          },
        },
        {
          name: "Indigo",
          ios: "./assets/app-icons/indigo.png",
          android: {
            foregroundImage: "./assets/app-icons/indigo.png",
            backgroundColor: "#414781",
          },
        },
        {
          name: "Violet",
          ios: "./assets/app-icons/violet.png",
          android: {
            foregroundImage: "./assets/app-icons/violet.png",
            backgroundColor: "#66437D",
          },
        },
        {
          name: "Rose",
          ios: "./assets/app-icons/rose.png",
          android: {
            foregroundImage: "./assets/app-icons/rose.png",
            backgroundColor: "#84465F",
          },
        },
        {
          name: "Red",
          ios: "./assets/app-icons/red.png",
          android: {
            foregroundImage: "./assets/app-icons/red.png",
            backgroundColor: "#8D403D",
          },
        },
        {
          name: "Orange",
          ios: "./assets/app-icons/orange.png",
          android: {
            foregroundImage: "./assets/app-icons/orange.png",
            backgroundColor: "#925134",
          },
        },
        {
          name: "Gold",
          ios: "./assets/app-icons/gold.png",
          android: {
            foregroundImage: "./assets/app-icons/gold.png",
            backgroundColor: "#80651F",
          },
        },
        {
          name: "Black",
          ios: "./assets/app-icons/black.png",
          android: {
            foregroundImage: "./assets/app-icons/black.png",
            backgroundColor: "#292D2C",
          },
        },
      ],
    ],
    [
      "expo-notifications",
      {
        enableBackgroundRemoteNotifications: true,
        // Alarm sounds for on-call pages (28 s mono 44.1 kHz ima4, under the 30 s iOS limit).
        sounds: [
          "./assets/sounds/hark-page.caf",
          "./assets/sounds/hark-beacon.caf",
          "./assets/sounds/hark-pager.caf",
          "./assets/sounds/hark-sonar.caf",
          "./assets/sounds/hark-radar.caf",
          "./assets/sounds/hark-klaxon.caf",
          "./assets/sounds/hark-chime-rise.caf",
          "./assets/sounds/hark-wind-chimes.caf",
        ],
      },
    ],
    "expo-web-browser",
    [
      "expo-splash-screen",
      {
        backgroundColor: "#035B49",
      },
    ],
    [
      "expo-build-properties",
      {
        ios: {
          deploymentTarget: "26.0",
        },
      },
    ],
    [
      "expo-widgets",
      {
        bundleIdentifier: `${bundleIdentifier}.widgets`,
        groupIdentifier: `group.${bundleIdentifier}`,
        enablePushNotifications: true,
        frequentUpdates: true,
      },
    ],
    [
      "@bacons/apple-targets",
      {
        appleTeamId: process.env.APPLE_TEAM_ID ?? "9G68SMNHEU",
      },
    ],
    "./plugins/with-ios-aps-environment",
  ],
  extra: {
    /** Read by the app to decide whether to offer the Critical Alerts prompt. */
    criticalAlerts,
    eas: {
      projectId: process.env.EAS_PROJECT_ID ?? "0fce08a7-f312-4b58-a907-85a648113946",
    },
  },
});
