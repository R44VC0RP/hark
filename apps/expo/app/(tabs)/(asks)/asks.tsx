import { useLocalSearchParams } from "expo-router";
import { AsksDeckView } from "../../asks/deck";

/** The Asks tab: the Review Deck, embedded above the floating tab bar. */
export default function AsksTabScreen() {
  const params = useLocalSearchParams<{ project?: string; askId?: string }>();
  const project =
    typeof params.project === "string" && params.project.trim() ? params.project.trim() : null;
  const askId =
    typeof params.askId === "string" && params.askId.trim() ? params.askId.trim() : null;
  return <AsksDeckView embedded initialAskId={askId} initialProject={project} />;
}
