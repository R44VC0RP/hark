import { Stack } from "expo-router";
import { stackScreenOptions } from "../../../src/ui/tokens";

export const unstable_settings = { initialRouteName: "inbox" };

/**
 * Inbox tab: Inbox › Project › Notification, and History. The Inbox has no
 * large title: its bold "Inbox" sits in the bar's leading slot on the same
 * line as the glass Account button (`inbox.tsx`), so no row is spent on the
 * button alone. `headerTitle` stays empty so iOS never centres a second
 * "Inbox"; `title` still names the screen for back menus and VoiceOver.
 */
export default function InboxLayout() {
  return (
    <Stack screenOptions={stackScreenOptions}>
      <Stack.Screen
        name="inbox"
        options={{ title: "Inbox", headerTitle: "", headerLargeTitleEnabled: false }}
      />
    </Stack>
  );
}
