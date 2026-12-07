import type { TeamInvitePreviewDto, TeamJoinResponse } from "@hark/contracts";
import * as Device from "expo-device";
import { Redirect, Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { confirmSwitchAccount } from "../../src/lib/account";
import { ApiError, api } from "../../src/lib/api";
import { refreshDirectory } from "../../src/lib/app-directory";
import { useSession } from "../../src/lib/auth";
import { haptic } from "../../src/lib/haptics";
import { PREVIEW_TEAM_ID, previewInvite } from "../../src/lib/inbox-preview";
import { isPad } from "../../src/lib/layout";
import { backOr, leaveSheetThenPush } from "../../src/lib/navigation";
import { memberCountLabel, PENDING_JOIN_CODE_KEY, roleLabel } from "../../src/lib/teams";
import { Avatar } from "../../src/ui/avatar";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { ActionRow, LabeledRow, List, Row, Section } from "../../src/ui/list";
import { Text } from "../../src/ui/text";
import { metrics, palette, space } from "../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
const AVATAR = 64;
/**
 * Short iPhones (SE, 667 pt) and iPad, whose form sheet is about 660 pt tall
 * in a much taller window: a smaller avatar, title and message, tighter and
 * with no space above, so the details (Joining As, Switch Account…) end above
 * the Join button at rest instead of under it (SS-05, the rule V-01 set for
 * the Page sheet).
 */
const SHORT_SCREEN = 700;
const SHORT_AVATAR = 40;

type LoadFailure = { kind: "unavailable" | "network" | "other"; message?: string };

/**
 * Join a team from an invite link (DESIGN.md 5.19): who invited you, to
 * what, and one prominent Join in the sheet's bottom toolbar. Signed out,
 * the code is saved and the invite reopens right after sign-in.
 *
 * The preview says how the invite relates to the person looking (`viewer`),
 * so the sheet answers before anyone taps Join: already on the team (they
 * accepted it on the web, or earlier here) says so and opens the team; an
 * invite bound to another address says whose it is and offers Switch
 * Account. Older servers answer without `viewer`; Join then finds out
 * (403, or `joined: false`).
 */
export default function JoinTeamSheet() {
  const { data: session, isPending } = useSession();
  const router = useRouter();
  const { code: rawCode } = useLocalSearchParams<{ code: string }>();
  const code = String(rawCode ?? "");
  const [invite, setInvite] = useState<TeamInvitePreviewDto | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [alreadyMember, setAlreadyMember] = useState<{ id: string; name: string } | null>(null);
  /** The invite is bound to another email: the server refused it for this account. */
  const [wrongAccount, setWrongAccount] = useState(false);
  const signedOut = !isPending && !session && !simulatorPreview;
  const { height } = useWindowDimensions();
  const short = isPad || height < SHORT_SCREEN;

  useEffect(() => {
    // Remember the invite so it reopens right after sign-in.
    if (signedOut && code) void SecureStore.setItemAsync(PENDING_JOIN_CODE_KEY, code);
  }, [signedOut, code]);

  const load = useCallback(() => {
    if (simulatorPreview) {
      setInvite(previewInvite);
      return;
    }
    void api
      .previewTeamInvite(code)
      .then((result) => {
        setInvite(result);
        setFailure(null);
      })
      .catch((cause: unknown) =>
        setFailure(
          cause instanceof ApiError && (cause.status === 404 || cause.status === 410)
            ? {
                kind: "unavailable",
                message:
                  "This invite has expired or was already used. Ask your teammate for a new link.",
              }
            : isNetworkError(cause)
              ? { kind: "network" }
              : {
                  kind: "other",
                  message: cause instanceof Error ? cause.message : undefined,
                },
        ),
      );
  }, [code]);

  useEffect(() => {
    if (!signedOut) load();
  }, [load, signedOut]);

  // Sign In shows the invite while the person signs in.
  if (signedOut) return <Redirect href={{ pathname: "/", params: { invite: code } }} />;
  const email = session?.user.email ?? null;
  const viewer = invite?.viewer;
  /** Already on the team: told by the preview, or by Join's answer. */
  const onTeam =
    alreadyMember ??
    (invite && viewer?.member && viewer.teamId
      ? { id: viewer.teamId, name: invite.teamName }
      : null);
  const otherAccount = !onTeam && (wrongAccount || viewer?.emailMatches === false);

  /** The team's page in Teams. */
  const openTeam = (teamId: string) => {
    void refreshDirectory().catch(() => {});
    leaveSheetThenPush({ pathname: "/teams/[id]", params: { id: teamId } });
  };

  /** Apps shows and highlights the team. */
  const showTeamApps = (teamId: string) => {
    void refreshDirectory().catch(() => {});
    router.dismissTo({ pathname: "/apps", params: { team: teamId } });
  };

  const join = async () => {
    if (joining || !invite) return;
    setJoining(true);
    setJoinError(null);
    try {
      const result: Pick<TeamJoinResponse, "joined"> & { team: { id: string; name: string } } =
        simulatorPreview
          ? { joined: true, team: { id: PREVIEW_TEAM_ID, name: invite.teamName } }
          : await api.acceptTeamInvite(code);
      if (!result.joined) {
        // The server leaves the invite unused when you're already a member.
        // Said in the sheet, not in an alert: leaving the sheet from an
        // alert's button while the alert is still going away froze both on
        // screen (checked in the simulator).
        setAlreadyMember(result.team);
        return;
      }
      haptic.success();
      showTeamApps(result.team.id);
    } catch (cause) {
      haptic.error();
      // 403: the invite was sent to another email address. Said as a notice
      // with a way forward, not as an error under a Join that can't work.
      if (cause instanceof ApiError && cause.status === 403) setWrongAccount(true);
      else setJoinError(cause instanceof Error ? cause.message : "Couldn’t join this team.");
    } finally {
      setJoining(false);
    }
  };

  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel="Close"
          icon="xmark"
          onPress={() => backOr("/apps")}
        />
      </Stack.Toolbar>
      <List reading>
        {!invite ? (
          failure?.kind === "unavailable" ? (
            <EmptyState message={failure.message} symbol="link" title="Invite Unavailable" />
          ) : failure ? (
            <ErrorState
              network={failure.kind === "network"}
              onRetry={() => {
                setFailure(null);
                load();
              }}
              title="Couldn’t Load Invite"
            />
          ) : (
            <LoadingState />
          )
        ) : (
          <>
            <View style={[styles.hero, short && styles.heroShort]}>
              <Avatar name={invite.teamName} size={short ? SHORT_AVATAR : AVATAR} />
              <Text accessibilityRole="header" align="center" variant={short ? "title2" : "title1"}>
                {onTeam ? `You’re on ${onTeam.name}` : `Join ${invite.teamName} on Sidetone`}
              </Text>
              <Text align="center" color="secondaryLabel" variant={short ? "subheadline" : "body"}>
                {onTeam
                  ? "Nothing to join. The team’s apps and on-call are in Teams."
                  : `${invite.invitedBy} invited you. You’ll see ${invite.teamName}’s apps in Sidetone and can be added to its on-call rotations.`}
              </Text>
            </View>
            {/*
              What happened after Join sits right under the hero, where it is
              seen first; below Details it ended under the bottom toolbar.
            */}
            {otherAccount ? (
              <Section>
                <Row
                  subtitle={`It was sent to ${invite.emailHint ?? "a different email address"}. You’re signed in as ${email ?? "another account"}.`}
                  subtitleLines={3}
                  symbol="person.crop.circle.badge.exclamationmark"
                  symbolColor="danger"
                  title="This Invite Is for Another Account"
                />
              </Section>
            ) : null}
            <Section
              footer="Each team app still asks before signing you in, and you choose what it sees."
              title="Details"
            >
              <LabeledRow label="Team" value={invite.teamName} />
              <LabeledRow label="Invited By" value={invite.invitedBy} />
              <LabeledRow label="Role" value={roleLabel(invite.role)} />
              <LabeledRow label="Members" value={memberCountLabel(invite.memberCount)} />
              {/* For another account, the notice above already says who is signed in. */}
              {email && !onTeam && !otherAccount ? (
                <LabeledRow label="Joining As" value={email} />
              ) : null}
              {email && !onTeam && !otherAccount ? (
                <ActionRow
                  accessibilityHint="Signs out and keeps the invite for another account"
                  onPress={() => confirmSwitchAccount(code, email)}
                  symbol="person.crop.circle"
                  title="Switch Account…"
                />
              ) : null}
            </Section>
            {joinError ? (
              <Text
                accessibilityLiveRegion="polite"
                color="danger"
                style={styles.error}
                variant="footnote"
              >
                {joinError}
              </Text>
            ) : null}
          </>
        )}
      </List>
      {invite ? (
        <Stack.Toolbar placement="bottom">
          <Stack.Toolbar.Spacer />
          {onTeam ? (
            <Stack.Toolbar.Button
              accessibilityHint={`Opens ${onTeam.name} in Teams`}
              onPress={() => openTeam(onTeam.id)}
              tintColor={palette.accent}
              variant="prominent"
            >
              Continue
            </Stack.Toolbar.Button>
          ) : otherAccount && email ? (
            <Stack.Toolbar.Button
              accessibilityHint="Signs out and keeps the invite for another account"
              onPress={() => confirmSwitchAccount(code, email)}
              tintColor={palette.accent}
              variant="prominent"
            >
              Switch Account…
            </Stack.Toolbar.Button>
          ) : (
            <Stack.Toolbar.Button
              accessibilityHint={`Adds you to ${invite.teamName}`}
              disabled={joining}
              onPress={() => void join()}
              tintColor={palette.accent}
              variant="prominent"
            >
              {joining ? "Joining…" : `Join ${invite.teamName}`}
            </Stack.Toolbar.Button>
          )}
          <Stack.Toolbar.Spacer />
        </Stack.Toolbar>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: "center",
    gap: space.s,
    marginTop: space.l,
    paddingHorizontal: metrics.rowPaddingHorizontal,
  },
  heroShort: {
    gap: space.xxs,
    marginTop: 0,
  },
  error: {
    marginTop: space.s,
    paddingHorizontal: metrics.rowPaddingHorizontal,
  },
});
