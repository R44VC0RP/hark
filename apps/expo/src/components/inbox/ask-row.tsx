import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { type AccessibilityActionEvent, StyleSheet, View } from "react-native";
import {
  type AskInteraction,
  binaryAnswers,
  PRIORITY_WORDS,
  readableText,
  recommendedLabels,
} from "../../lib/asks";
import { formatAgo, formatTimeLeft, spokenTime } from "../../lib/dates";
import { type RequestOutcome, useHasAskDraft } from "../../lib/inbox-cache";
import type { InteractionAnswer } from "../../lib/interactions";
import { spoken } from "../../ui/a11y";
import { SourceAvatar } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { Cell, useBreakable, useStackedRows, useTextMeasure } from "../../ui/list";
import { Text, useFontScale } from "../../ui/text";
import { colors, metrics, space } from "../../ui/tokens";
import { outcomeLine } from "./format";

interface AskRowProps {
  item: AskInteraction;
  /** Shown after the source when the ask's session names no repo. */
  projectName: string | null;
  /** This row's answer is being sent. */
  sending: boolean;
  /** Its buttons wait (its own answer is out). */
  busy: boolean;
  /** The ask stopped waiting while on screen: what happened shows where the buttons were. */
  outcome: RequestOutcome | null;
  /** Re-renders the relative times; pass the Inbox's minute tick. */
  now: number;
  /** One-tap answers: yes/no, approve/deny, Accept (the recommendation). */
  onAnswer: (item: AskInteraction, answer: InteractionAnswer) => void;
  /** Opens the ask sheet; `reply` focuses its reply field. */
  onOpen: (item: AskInteraction, reply: boolean) => void;
}

/**
 * An ask in Needs You or Later (SPEC 6.1), built like `RequestRow` so it
 * settles the same way: who asks and from which repo, the title, the prompt
 * (3 lines: the sheet has the rest), the recommendation, and "Now · 13 min
 * left · 2 Attachments", then its answers. When the title and prompt are the
 * whole question, yes/no and approval answer in one tap, and so does Accept
 * (every recommended option); Choose… and Reply… open the sheet. An ask with
 * a body, attachments or links has one bordered Review… instead. The text
 * opens the sheet too. Once it stops waiting, the row keeps its exact size:
 * the meta line and the buttons stay laid out, invisible and inert, and
 * what happened is drawn over their space.
 */
export const AskRow = memo(function AskRow({
  item,
  projectName,
  sending,
  busy,
  outcome,
  now,
  onAnswer,
  onOpen,
}: AskRowProps) {
  const stacked = useStackedRows();
  const breakable = useBreakable();
  const measure = useTextMeasure();
  const wide = measure !== null;
  const scale = useFontScale();
  // A saved note or reply shows on the button, as Mail marks drafts.
  const draft = useHasAskDraft(item.id);
  const ask = item.ask;
  // An ask with a body, attachments or links can't be answered from what
  // the row shows: its one button opens the sheet, where the answers are
  // (orchestrator ruling on SPEC 6.1). One-tap answers stay for asks whose
  // title and prompt are the whole question.
  const review = ask.body !== null || ask.attachments.length > 0 || ask.links.length > 0;
  const binary = review ? null : binaryAnswers(item);
  const recommended = item.kind === "choice" ? recommendedLabels(ask) : [];
  const accepts = !review && recommended.length > 0;
  const where = ask.context?.repo ?? projectName;
  const attachments = ask.attachments.length;
  const attachmentWords =
    attachments > 0 ? `${attachments} ${attachments === 1 ? "attachment" : "attachments"}` : null;
  // The classic rows' grammar (AV-05): clock "24 hr left", then "Time
  // Sensitive" for a "now" ask; "soon" and "later" say nothing.
  const timeLeft = formatTimeLeft(item.expiresAt, now);
  const priorityWords = PRIORITY_WORDS[ask.priority];
  const timing = priorityWords ? `${timeLeft} · ${priorityWords}` : timeLeft;
  const recommendation = recommended.length > 0 ? `Recommended: ${recommended.join(", ")}` : null;
  const settled = outcome !== null;
  const inactive = busy || settled;
  const result = outcome ? outcomeLine(outcome) : null;

  const open = (reply: boolean) => onOpen(item, reply);
  const accept = () => onAnswer(item, { action: "choose", options: recommended });
  // The button that opens the sheet: Review…, Choose…, Reply…, or Edit
  // Draft… with a draft. All bordered: filled accent is for buttons that
  // answer (AV-09); these only open the sheet.
  const sheetButton = review
    ? {
        title: draft ? "Edit Draft…" : "Review…",
        symbol: draft ? ("pencil" as const) : ("doc.text.magnifyingglass" as const),
        hint: draft ? "Opens your saved answer" : "Opens the request to read it and answer",
        reply: false,
      }
    : item.kind === "reply"
      ? {
          title: draft ? "Edit Draft…" : "Reply…",
          symbol: draft ? ("pencil" as const) : ("arrowshape.turn.up.left" as const),
          hint: draft ? "Opens your saved reply" : "Opens the request to reply",
          reply: true,
        }
      : item.kind === "choice"
        ? {
            title: draft ? "Edit Draft…" : "Choose…",
            symbol: draft ? ("pencil" as const) : ("list.bullet" as const),
            hint: draft ? "Opens your saved answer" : "Opens the request to choose",
            reply: false,
          }
        : null;

  const actions = [
    { name: "open", label: "Open Details" },
    ...(settled
      ? []
      : binary
        ? [
            { name: "primary", label: binary.primary.label },
            { name: "secondary", label: binary.secondary.label },
          ]
        : review
          ? [{ name: "review", label: "Review" }]
          : item.kind === "reply"
            ? [{ name: "reply", label: "Reply" }]
            : [
                ...(accepts
                  ? [{ name: "accept", label: `Accept, ${recommended.join(", ")}` }]
                  : []),
                { name: "choose", label: "Choose" },
              ]),
  ];
  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    const name = event.nativeEvent.actionName;
    if (name === "open") return open(false);
    if (inactive) return;
    if (name === "primary" && binary) onAnswer(item, { action: binary.primary.action });
    else if (name === "secondary" && binary) onAnswer(item, { action: binary.secondary.action });
    else if (name === "accept" && accepts) accept();
    else if (name === "choose" || name === "review") open(false);
    else if (name === "reply") open(true);
  };
  const source = where ? `${item.sourceName}, ${where}` : item.sourceName;
  // No bidi or zero-width tricks in what the row shows or speaks (AR1-15).
  const prompt = readableText(item.prompt, { lines: true });
  const label = spoken(
    item.title,
    prompt,
    source,
    result ? result.text : spokenTime(priorityWords ? `${timeLeft}, ${priorityWords}` : timeLeft),
    result ? result.note : recommendation,
    result ? null : attachmentWords,
  );

  const time = (
    <Text color="tertiaryLabel" tabular variant="footnote">
      {formatAgo(item.createdAt, now)}
    </Text>
  );
  // "🕘 13 min left · Time Sensitive · 📎 2 attachments". It keeps its line in
  // every state; settled, it is invisible and the note is drawn over it.
  const metaLine = (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.meta, settled && styles.spent]}
    >
      <SymbolView
        name="clock"
        size={Math.round(12 * scale)}
        style={styles.clock}
        tintColor={colors.tertiaryLabel}
      />
      <Text color="tertiaryLabel" tabular variant="footnote">
        {attachmentWords ? `${timing} · ` : timing}
      </Text>
      {attachmentWords ? (
        <View style={styles.attachments}>
          <SymbolView
            name="paperclip"
            size={Math.round(12 * scale)}
            tintColor={colors.tertiaryLabel}
          />
          <Text color="tertiaryLabel" tabular variant="footnote">
            {attachmentWords}
          </Text>
        </View>
      ) : null}
    </View>
  );
  // Wide rows: the note sits on the meta line, the answer on the trailing
  // edge where the buttons were.
  const meta = (
    <View>
      {metaLine}
      {result && wide ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.noteOverlay}
        >
          <Text color="secondaryLabel" numberOfLines={1} variant="footnote">
            {result.note}
          </Text>
        </View>
      ) : null}
    </View>
  );
  const copy = (
    <View
      accessibilityActions={actions}
      accessibilityHint="Opens the request"
      accessibilityLabel={label}
      accessible
      onAccessibilityAction={onAccessibilityAction}
      onAccessibilityTap={() => open(false)}
      style={[wide ? [styles.copyWide, measure] : styles.full, styles.copy]}
    >
      <View style={styles.sourceLine}>
        {/* The source's image, else the ask's own image, else its monogram tile. */}
        <SourceAvatar name={item.sourceName} size={24} url={item.imageUrl ?? item.sourceImageUrl} />
        <Text
          color="secondaryLabel"
          numberOfLines={stacked ? undefined : 1}
          style={styles.source}
          variant="footnote"
        >
          <Text color="secondaryLabel" variant="footnote" weight="600">
            {item.sourceName}
          </Text>
          {where ? ` · ${where}` : ""}
        </Text>
        {stacked || wide ? null : time}
      </View>
      {/* At accessibility sizes the time stacks under the source (3.6). */}
      {stacked ? time : null}
      <Text
        color={settled ? "secondaryLabel" : "label"}
        numberOfLines={stacked ? undefined : 2}
        variant="headline"
      >
        {item.title}
      </Text>
      <Text color="secondaryLabel" numberOfLines={stacked ? undefined : 3} variant="subheadline">
        {prompt}
      </Text>
      {recommendation ? (
        // Dims with the title once settled, so it never outranks it (AV-10).
        <Text
          color={settled ? "secondaryLabel" : "label"}
          numberOfLines={stacked ? undefined : 2}
          variant="subheadline"
        >
          {/* At accessibility sizes a word wider than the line breaks between
              syllables ("Recom-mended:", never "Recommended / : Filled");
              below that a label's own hyphen holds ("eu-west-1" moves whole). */}
          {stacked ? breakable(recommendation) : holdHyphens(recommendation)}
        </Text>
      ) : null}
      {wide ? meta : null}
    </View>
  );

  const buttons = (
    <View style={wide ? styles.full : [styles.full, styles.footButtons]}>
      {/*
        Settled: the buttons keep their space (so the row keeps its height)
        but are invisible, hidden from VoiceOver and take no touches; what
        happened sits on top of that space.
      */}
      <View
        accessibilityElementsHidden={settled}
        importantForAccessibility={settled ? "no-hide-descendants" : "auto"}
        pointerEvents={settled ? "none" : "auto"}
        style={[styles.actions, stacked && styles.actionsStacked, settled && styles.spent]}
      >
        {binary ? (
          <>
            <Button
              disabled={inactive}
              onPress={() => onAnswer(item, { action: binary.secondary.action })}
              style={stacked ? null : styles.action}
              title={binary.secondary.label}
              variant="bordered"
            />
            <Button
              busy={sending}
              busyTitle="Sending…"
              disabled={inactive}
              onPress={() => onAnswer(item, { action: binary.primary.action })}
              style={stacked ? null : styles.action}
              title={binary.primary.label}
              variant="prominent"
            />
          </>
        ) : sheetButton ? (
          <>
            <Button
              accessibilityHint={sheetButton.hint}
              disabled={inactive}
              onPress={() => open(sheetButton.reply)}
              style={stacked ? null : styles.action}
              // Beside Accept it is half a row (120 pt on iPad): the label
              // alone, as SPEC 6.1 has it; full width it leads with its symbol.
              symbol={accepts ? undefined : sheetButton.symbol}
              title={sheetButton.title}
              variant="bordered"
            />
            {accepts ? (
              <Button
                accessibilityHint={`Sends ${recommended.join(", ")}`}
                busy={sending}
                busyTitle="Sending…"
                disabled={inactive}
                onPress={accept}
                style={stacked ? null : styles.action}
                title="Accept"
                variant="prominent"
              />
            ) : null}
          </>
        ) : null}
      </View>
      {result && wide ? <OutcomeLine {...result} scale={scale} /> : null}
    </View>
  );

  // The text opens the sheet; its buttons are their own elements. A press
  // in the row's margins opens the sheet too, never an answer.
  if (wide) {
    return (
      <Cell accessible={false} onPress={() => open(false)} style={[styles.row, styles.rowWide]}>
        {copy}
        <View style={styles.trailing}>
          <View style={styles.timeWide}>{time}</View>
          {buttons}
        </View>
      </Cell>
    );
  }
  return (
    <Cell accessible={false} onPress={() => open(false)} style={styles.row}>
      {copy}
      <View style={styles.foot}>
        {metaLine}
        {buttons}
        {result ? <OutcomeBlock {...result} scale={scale} stacked={stacked} /> : null}
      </View>
    </Cell>
  );
});

/** Notes that only repeat the answer ("✓ Replied" / "Reply sent"): the compact overlay drops them. */
const ROUTINE_NOTES = new Set(["Answer sent", "Reply sent"]);

/**
 * Compact: the answer in one small capsule ("✓ Approved", "✓ Replied"),
 * centred over the meta line and the buttons, with a note under it only
 * when it says something the answer doesn't ("Answered on another device").
 * Drawn over them, and cut to their space, so no wording can change the
 * row's height. VoiceOver still hears the note in the row's label.
 */
function OutcomeBlock({
  text,
  symbol,
  done,
  note,
  scale,
  stacked,
}: ReturnType<typeof outcomeLine> & { scale: number; stacked: boolean }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.block}
    >
      <View style={[styles.blockAnswer, done ? styles.capsuleDone : styles.capsuleClosed]}>
        <SymbolView
          name={symbol}
          size={Math.round(15 * scale)}
          tintColor={done ? colors.accent : colors.secondaryLabel}
        />
        <Text
          color={done ? "accent" : "secondaryLabel"}
          numberOfLines={stacked ? 2 : 1}
          style={styles.answerText}
          variant="subheadline"
          weight="600"
        >
          {text}
        </Text>
      </View>
      {ROUTINE_NOTES.has(note) ? null : (
        <Text
          align="center"
          color="secondaryLabel"
          numberOfLines={stacked ? 2 : 1}
          variant="footnote"
        >
          {note}
        </Text>
      )}
    </View>
  );
}

/** Wide rows: "✓ Merge Now" (accent) or "Dismissed" (grey) on the trailing edge where the buttons were. */
function OutcomeLine({
  text,
  symbol,
  done,
  scale,
}: ReturnType<typeof outcomeLine> & { scale: number }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.answer}
    >
      <SymbolView
        name={symbol}
        size={Math.round(17 * scale)}
        tintColor={done ? colors.accent : colors.secondaryLabel}
      />
      <Text
        color={done ? "accent" : "secondaryLabel"}
        numberOfLines={1}
        style={styles.answerText}
        variant="subheadline"
        weight="600"
      >
        {text}
      </Text>
    </View>
  );
}

/** Hyphens inside a label ("eu-west-1", "v2-beta") as non-breaking hyphens, so a line breaks between labels. */
function holdHyphens(text: string): string {
  return text.replace(/([\p{L}\p{N}])-(?=[\p{L}\p{N}])/gu, "$1\u2011");
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: space.s,
    paddingVertical: space.s,
    // Opaque like a table cell, as request rows are.
    backgroundColor: colors.cell,
  },
  rowWide: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: space.xl,
  },
  copyWide: {
    minWidth: 0,
    flex: 1,
  },
  trailing: {
    width: metrics.trailingColumnWidth,
    justifyContent: "space-between",
    alignItems: "flex-end",
  },
  /** The time sits on the source line's centre (the 24-pt avatar). */
  timeWide: {
    minHeight: 24,
    justifyContent: "center",
  },
  full: {
    width: "100%",
  },
  copy: {
    gap: 2,
  },
  sourceLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    marginBottom: space.xxs,
  },
  source: {
    minWidth: 0,
    flex: 1,
  },
  meta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    marginTop: space.xxs,
  },
  clock: {
    marginRight: space.xxs,
  },
  attachments: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  actions: {
    flexDirection: "row",
    gap: space.xs,
  },
  actionsStacked: {
    flexDirection: "column-reverse",
  },
  action: {
    flex: 1,
  },
  spent: {
    opacity: 0,
  },
  /**
   * Compact: the meta line and the buttons in one view, at the places they
   * would have in the copy (4 pt under the prompt, 12 pt above the buttons),
   * so the overlay can cover both.
   */
  foot: {
    marginTop: 2 - space.s,
  },
  footButtons: {
    marginTop: space.s,
  },
  noteOverlay: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    alignItems: "center",
    marginTop: space.xxs,
  },
  block: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: space.m,
  },
  blockAnswer: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: space.xxs + 2,
    paddingVertical: 5,
    paddingHorizontal: space.m,
    borderRadius: 999,
    borderCurve: "continuous",
  },
  capsuleDone: {
    backgroundColor: colors.accentSoft,
  },
  capsuleClosed: {
    backgroundColor: colors.fill,
  },
  answer: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space.xs,
  },
  answerText: {
    flexShrink: 1,
  },
});
