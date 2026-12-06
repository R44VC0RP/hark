import { type AskProjectSummaryDto, INBOX_UNFILED_PROJECT } from "@hark/contracts";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { readableText } from "../../lib/asks";
import { Text } from "../../ui/text";
import { colors, palette, space } from "../../ui/tokens";

export interface ProjectFilterBarProps {
  projects: readonly AskProjectSummaryDto[];
  /** `null` = All projects, `"unfiled"` = asks without a project, otherwise projectId or name. */
  selected: string | null;
  totalCount: number;
  horizontalPadding?: number;
  onSelect: (projectKey: string | null) => void;
}

/** Stable route/filter key for an `AskProjectSummaryDto`. */
export function askProjectKey(project: Pick<AskProjectSummaryDto, "projectId">): string {
  return project.projectId ?? INBOX_UNFILED_PROJECT;
}

/** True when a filter param (id, `"unfiled"`, or case-insensitive name) matches a project summary. */
export function matchesAskProject(
  project: Pick<AskProjectSummaryDto, "projectId" | "name">,
  selected: string | null,
): boolean {
  if (!selected) return false;
  const normalized = selected.trim().toLowerCase();
  if (project.projectId === null) {
    return normalized === INBOX_UNFILED_PROJECT || normalized === "other";
  }
  return project.projectId === selected || project.name.trim().toLowerCase() === normalized;
}

/** Display name for a project capsule (`"Other"` when unfiled). */
export function askProjectLabel(project: Pick<AskProjectSummaryDto, "projectId" | "name">): string {
  return project.projectId === null ? "Other" : readableText(project.name);
}

/**
 * Horizontal per-project filter strip for the Asks Review Deck:
 * `All · N`, `<project> · N`, `Other · N`.
 * Renders only when at least one project has open asks.
 */
export function ProjectFilterBar({
  projects,
  selected,
  totalCount,
  horizontalPadding = space.m,
  onSelect,
}: ProjectFilterBarProps) {
  const activeProjects = projects
    .filter((project) => project.openCount > 0)
    .sort((a, b) => {
      if (a.projectId === null) return 1;
      if (b.projectId === null) return -1;
      return a.name.localeCompare(b.name);
    });
  if (activeProjects.length === 0) return null;

  const allSelected = selected === null;

  return (
    <View style={styles.wrapper}>
      <ScrollView
        accessibilityRole="tablist"
        contentContainerStyle={[styles.row, { paddingHorizontal: horizontalPadding }]}
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
      >
        <FilterCapsule
          count={totalCount}
          label="All"
          onPress={() => onSelect(null)}
          selected={allSelected}
          testID="deck-filter-all"
        />
        {activeProjects.map((project) => {
          const key = askProjectKey(project);
          const label = askProjectLabel(project);
          const isSelected = matchesAskProject(project, selected);
          return (
            <FilterCapsule
              count={project.openCount}
              key={key}
              label={label}
              onPress={() => onSelect(key)}
              selected={isSelected}
              testID={`deck-filter-${key}`}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

function FilterCapsule({
  label,
  count,
  selected,
  onPress,
  testID,
}: {
  label: string;
  count: number;
  selected: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      accessibilityLabel={`${label}, ${count} open`}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.capsule,
        selected ? styles.capsuleSelected : styles.capsuleIdle,
        pressed && (selected ? styles.capsuleSelectedPressed : styles.capsuleIdlePressed),
      ]}
      testID={testID}
    >
      <Text
        color={selected ? "onAccent" : "label"}
        maxFontSizeMultiplier={1.3}
        numberOfLines={1}
        variant="footnote"
        weight="600"
      >
        {label}
      </Text>
      <Text
        color={selected ? "onAccent" : "secondaryLabel"}
        maxFontSizeMultiplier={1.3}
        style={selected ? styles.countSelected : null}
        tabular
        variant="footnote"
        weight="500"
      >
        {`· ${count}`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    flexShrink: 0,
    marginTop: -5,
    paddingBottom: space.s - 5,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingVertical: 5,
  },
  capsule: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 34,
    paddingHorizontal: space.s,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: "continuous",
    maxWidth: 220,
  },
  capsuleSelected: {
    backgroundColor: palette.accent,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.accent,
  },
  capsuleSelectedPressed: {
    backgroundColor: palette.accentPressed,
  },
  capsuleIdle: {
    backgroundColor: colors.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  capsuleIdlePressed: {
    backgroundColor: colors.fill,
  },
  countSelected: {
    opacity: 0.85,
  },
});
