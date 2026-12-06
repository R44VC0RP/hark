const { withBaseMod } = require("expo/config-plugins");

/**
 * Keep `aps-environment` aligned with `EXPO_PUBLIC_APNS_ENVIRONMENT`.
 * `expo-widgets` unconditionally resets `aps-environment` to `"development"`.
 * Expo's `withEntitlementsPlist` (`withMod`) runs actions before `nextMod` in
 * LIFO order, so a last-listed plugin using `withMod` would still be
 * overwritten by `expo-widgets`. Awaiting `nextMod` first ensures this runs
 * after every earlier entitlements mod regardless of stack order.
 */
module.exports = function withIosApsEnvironment(config) {
  const apsEnvironment =
    process.env.EXPO_PUBLIC_APNS_ENVIRONMENT === "production" ? "production" : "development";

  return withBaseMod(config, {
    platform: "ios",
    mod: "entitlements",
    isProvider: false,
    async action({ modRequest: { nextMod, ...modRequest }, ...mod }) {
      const results = await nextMod({ ...mod, modRequest });
      results.modResults["aps-environment"] = apsEnvironment;
      if (!results.ios) {
        results.ios = {};
      }
      results.ios.entitlements = results.modResults;
      return results;
    },
  });
};
