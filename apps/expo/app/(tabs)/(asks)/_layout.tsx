import { Stack } from "expo-router";
import { stackScreenOptions } from "../../../src/ui/tokens";

export const unstable_settings = { initialRouteName: "asks" };

/** Asks tab: the swipeable deck draws its own inline top bar. */
export default function AsksLayout() {
  return (
    <Stack screenOptions={stackScreenOptions}>
      <Stack.Screen name="asks" options={{ title: "Asks", headerShown: false }} />
    </Stack>
  );
}
