import type { PendingTeamInviteDto, TeamDto } from "@hark/contracts";
import * as Device from "expo-device";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { PendingInvites } from "../../../../src/components/setup/pending-invites";
import { OncallStatusRow, oncallStatus } from "../../../../src/components/teams/oncall-status";
import { PageRow, sortPages } from "../../../../src/components/teams/page-row";
import { api } from "../../../../src/lib/api";
import {
  refreshDirectory,
  useDirectory,
  useDirectoryLoadFailed,
} from "../../../../src/lib/app-directory";
import { useSession } from "../../../../src/lib/auth";
import { alertFailure } from "../../../../src/lib/haptics";
import { previewTeams } from "../../../../src/lib/inbox-preview";
import { pagingSetupRemaining, pagingTeams, useDeviceReadiness } from "../../../../src/lib/setup";
import { memberCountLabel, roleLabel } from "../../../../src/lib/teams";
import { TabRootToolbar } from "../../../../src/ui/account-button";
import { Avatar } from "../../../../src/ui/avatar";
import { EmptyState, ErrorState, LoadingState } from "../../../../src/ui/empty-state";
import { List, Row, Section, useLargeText, useStackedRows } from "../../../../src/ui/list";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** Relative times ("4 min ago") move on once a minute. */
const TICK_MS = 60_000;
const AVATAR = 36;

/**
 * "Owner · 5 members · 3 apps" on one line (the row never wraps it, so no "·"
 * ends a line, V-06); one fact per line at accessibility sizes.
 */
function teamSubtitle(team: TeamDto, stacked: boolean): string {
  const apps = team.appCount === 1 ? "1 app" : `${team.appCount} apps`;
  return [roleLabel(team.role), memberCountLabel(team.memberCount), team.appCount > 0 ? apps : null]
    .filter(Boolean)
    .join(stacked ? "\n" : " · ");
}

/** Invites waiting for this person's address; none when the server can't say (offline, older server). */
async function loadPendingInvites(): Promise<PendingTeamInviteDto[]> {
  if (simulatorPreview) return [];
  try {
    return (await api.listPendingInvites()).invites;
  } catch {
    return [];
  }
}

/**
 * Teams (DESIGN.md 5.12), the third tab: where you stand on call, the pages
 * still open, and your teams. Everything reads the app directory the tab bar
 * badge and the pages accessory use, so they never disagree; pull to refresh
 * reloads it. "+" creates a team with a native prompt.
 *
 * Invites sent to this person's address sit above Your Teams, with Join,
 * only while there are any. They load with the tab (it waits for both), so
 * the list never shifts when they arrive; they are read again whenever the
 * tab comes into view, on pull to refresh, and after a join.
 */
export default function TeamsScreen() {
  const router = useRouter();
  const stacked = useStackedRows();
  // From xxxLarge a team's facts may take two lines ("Owner · 5 members ·
  // 2 apps" was cut on the SE, R-02).
  const largeText = useLargeText();
  const directory = useDirectory();
  const loadFailed = useDirectoryLoadFailed();
  const { data: session } = useSession();
  /** `null` until first read. */
  const [invites, setInvites] = useState<PendingTeamInviteDto[] | null>(null);
  const refreshInvites = useCallback(async () => {
    setInvites(await loadPendingInvites());
  }, []);
  useFocusEffect(
    useCallback(() => {
      void refreshInvites();
    }, [refreshInvites]),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const creating = useRef(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const onRefresh = async () => {
    setRefreshing(true);
    // A failed refresh keeps the last data on screen.
    await Promise.all([refreshDirectory().catch(() => {}), refreshInvites()]);
    setRefreshing(false);
  };

  const create = useCallback(
    async (value?: string) => {
      const name = value?.trim();
      if (!name || creating.current) return;
      creating.current = true;
      try {
        let team: TeamDto;
        if (simulatorPreview) {
          team = {
            id: `team_preview${Date.now().toString(36)}`,
            name,
            role: "owner",
            memberCount: 1,
            appCount: 0,
            oncallGroupCount: 0,
            seats: { used: 1, available: null, billable: 0 },
            plan: "free",
            createdAt: new Date().toISOString(),
          };
          previewTeams.push(team);
        } else {
          team = (await api.createTeam(name)).team;
        }
        router.push({ pathname: "/teams/[id]", params: { id: team.id } });
        void refreshDirectory().catch(() => {});
      } catch (cause) {
        alertFailure("Couldn’t Create Team", cause);
      } finally {
        creating.current = false;
      }
    },
    [router],
  );

  const newTeam = useCallback(() => {
    Alert.prompt(
      "New Team",
      "Name your team.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Create", onPress: (value?: string) => void create(value) },
      ],
      "plain-text",
    );
  }, [create]);

  const teams = directory?.teams ?? null;
  const oncall = directory?.oncall ?? null;
  const pages = useMemo(
    () => sortPages((oncall?.pages ?? []).filter((page) => page.status !== "resolved")),
    [oncall],
  );
  const showOncall =
    (oncall?.shifts.length ?? 0) > 0 ||
    pages.length > 0 ||
    (teams ?? []).some((team) => team.oncallGroupCount > 0);
  const status = oncallStatus(oncall, now);
  const [readiness] = useDeviceReadiness();
  const remaining = pagingSetupRemaining(pagingTeams(teams), readiness);

  return (
    <>
      <TabRootToolbar>
        {teams ? (
          <Stack.Toolbar.Button accessibilityLabel="New Team" icon="plus" onPress={newTeam} />
        ) : null}
      </TabRootToolbar>
      <List onRefresh={directory || loadFailed ? onRefresh : undefined} refreshing={refreshing}>
        {directory === null || invites === null ? (
          loadFailed ? (
            <ErrorState
              onRetry={() => void refreshDirectory().catch(() => {})}
              title="Couldn’t Load Teams"
            />
          ) : (
            <LoadingState />
          )
        ) : teams === null ? (
          <EmptyState
            message="This Sidetone server doesn’t support teams yet."
            symbol="person.2"
            title="Teams Aren’t Available"
          />
        ) : teams.length === 0 && invites.length === 0 ? (
          <EmptyState
            actionTitle="Create a Team"
            // The last two words keep together, so "sent." never sits alone (V-16).
            message={
              "Create a team to share apps with the people you work with and take turns being on call. Got an invite? Open the link your teammate\u00A0sent."
            }
            onAction={newTeam}
            symbol="person.2"
            title="No Teams Yet"
          />
        ) : (
          <>
            {/*
              Until this device can ring for a page, the first thing on Teams
              says what is left; it goes away by itself once it's done.
            */}
            {remaining ? (
              <Section>
                <Row
                  accessibilityHint="Opens the steps that get this device ready for pages"
                  chevron
                  onPress={() => router.push("/paging-setup")}
                  subtitle={remaining}
                  symbol="exclamationmark.triangle.fill"
                  symbolColor="danger"
                  title="Finish Paging Setup"
                  titleVariant="headline"
                />
              </Section>
            ) : null}
            {showOncall ? (
              <Section prominent title="On Call">
                <OncallStatusRow onPress={() => router.push("/oncall")} status={status} />
              </Section>
            ) : null}
            {pages.length > 0 ? (
              <Section detail={String(pages.length)} prominent title="Open Pages">
                {pages.map((page) => (
                  <PageRow key={page.id} now={now} page={page} />
                ))}
              </Section>
            ) : null}
            {invites.length > 0 ? (
              <PendingInvites
                email={session?.user.email}
                invites={invites}
                onChange={(rest, joined) => {
                  setInvites(rest);
                  if (joined) void refreshDirectory().catch(() => {});
                }}
                prominent
              />
            ) : null}
            {teams.length > 0 ? (
              <Section
                footer="Share apps with the people you work with and take turns being on call."
                prominent
                title="Your Teams"
              >
                {teams.map((team) => (
                  <Row
                    accessibilityHint="Shows members, invites and on-call groups"
                    chevron
                    key={team.id}
                    leading={<Avatar name={team.name} size={AVATAR} />}
                    leadingWidth={AVATAR}
                    onPress={() =>
                      router.push({ pathname: "/teams/[id]", params: { id: team.id } })
                    }
                    subtitle={teamSubtitle(team, stacked)}
                    subtitleLines={largeText ? 2 : 1}
                    title={team.name}
                  />
                ))}
              </Section>
            ) : null}
          </>
        )}
      </List>
    </>
  );
}
