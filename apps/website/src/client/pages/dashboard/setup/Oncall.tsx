import type {
  OncallGroupDto,
  OncallPageDto,
  TeamDto,
  TeamInviteCreateResponse,
  TeamInviteDto,
  TeamMemberDto,
} from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import {
  durationLabel,
  ErrorText,
  errorMessage,
  formatDateTime,
  nameList,
  PersonStack,
  relativeFuture,
  relativeTime,
} from "../../../components/DashboardKit";
import { GetTheApp, Listening, SignedOutPhoneHint } from "../../../components/dashboard/GetTheApp";
import { QrCode } from "../../../components/dashboard/QrCode";
import {
  AskAgent,
  RecipeDone,
  RecipePage,
  type RecipeStepState,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { RingStatus, useRingMe } from "../../../components/dashboard/RingMe";
import { GroupModal } from "../../../components/team/Oncall";
import { api } from "../../../lib/api";
import { useDashboard, usePoll } from "../../../lib/dashboard";
import { canManage, suggestTeamName, TEAM_NAME_MAX_CHARS } from "../../../lib/teams";
import {
  Button,
  buttonStyles,
  CopyField,
  Input,
  KeyValueList,
  KeyValueRow,
  StatusDot,
} from "../../../ui";
import { teamToSetUp } from "./progress";

const GROUP_NAME = "Primary on-call";
const HANDOFF = "09:00";

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Teams whose owner chose "add people later" during this visit. It only has
 * to last until the rotation starts: after that a team of one with a
 * rotation is plainly someone who started alone, on any device.
 */
const skippedInvites = new Set<string>();

/** What the steps are worked out from. `null` fields are still loading. */
export interface OncallSetupData {
  members: TeamMemberDto[] | null;
  groups: OncallGroupDto[] | null;
  /** Set when loading the team's on-call groups failed. */
  groupsError?: string | null;
  /** The team's newest pages, any status. */
  pages: OncallPageDto[] | null;
  /** Invites that are still open (owners and admins only; empty for members). */
  invites: TeamInviteDto[] | null;
  reloadMembers: () => Promise<unknown>;
  reloadGroups: () => Promise<unknown>;
  reloadPages: () => Promise<unknown>;
  reloadInvites: () => Promise<unknown>;
}

/** The four facts the recipe turns on. */
export function oncallSetupState(team: TeamDto | null, data: OncallSetupData, viewerId: string) {
  const members = data.members ?? [];
  const rotation = (data.groups?.length ?? 0) > 0;
  const solo = team ? (members.length <= 1 && rotation) || skippedInvites.has(team.id) : false;
  /** When the viewer last acknowledged a ring of their own, on any team. */
  const rangAt =
    members.find((member) => member.userId === viewerId)?.readiness?.lastTestAcknowledgedAt ?? null;
  /** A team page someone acknowledged or resolved proves the same thing. */
  const proven = (data.pages ?? []).find((page) => page.acknowledgedAt || page.resolvedAt) ?? null;
  const rung = rangAt !== null || proven !== null;
  return {
    loading:
      team !== null &&
      (data.members === null || (data.groups === null && !data.groupsError) || data.pages === null),
    invited: members.length > 1,
    solo,
    rotation,
    rangAt,
    proven,
    rung,
    complete: team !== null && (members.length > 1 || solo) && rotation && rung,
  };
}

/** Loads a team's members, groups, pages and open invites for the recipe's own screen. */
export function useOncallSetupData(team: TeamDto | null): OncallSetupData {
  const teamId = team?.id ?? null;
  const manage = team ? canManage(team.role) : false;
  const [members, setMembers] = useState<TeamMemberDto[] | null>(null);
  const [groups, setGroups] = useState<OncallGroupDto[] | null>(null);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [pages, setPages] = useState<OncallPageDto[] | null>(null);
  const [invites, setInvites] = useState<TeamInviteDto[] | null>(null);

  const reloadMembers = useCallback(async () => {
    if (!teamId) return;
    try {
      setMembers((await api.getTeam(teamId)).members);
    } catch {
      setMembers((current) => current ?? []);
    }
  }, [teamId]);
  const reloadGroups = useCallback(async () => {
    if (!teamId) return;
    try {
      setGroups((await api.listOncallGroups(teamId)).groups);
      setGroupsError(null);
    } catch {
      setGroupsError("Could not load on-call groups.");
    }
  }, [teamId]);
  const reloadPages = useCallback(async () => {
    if (!teamId) return;
    try {
      setPages((await api.listTeamPages(teamId, { status: "all", limit: 20 })).pages);
    } catch {
      setPages((current) => current ?? []);
    }
  }, [teamId]);
  const reloadInvites = useCallback(async () => {
    if (!teamId || !manage) {
      setInvites([]);
      return;
    }
    try {
      setInvites(openInvites((await api.listTeamInvites(teamId)).invites));
    } catch {
      setInvites((current) => current ?? []);
    }
  }, [teamId, manage]);

  useEffect(() => {
    setMembers(null);
    setGroups(null);
    setGroupsError(null);
    setPages(null);
    setInvites(null);
    void reloadMembers();
    void reloadGroups();
    void reloadPages();
    void reloadInvites();
  }, [reloadMembers, reloadGroups, reloadPages, reloadInvites]);

  return {
    members,
    groups,
    groupsError,
    pages,
    invites,
    reloadMembers,
    reloadGroups,
    reloadPages,
    reloadInvites,
  };
}

export function openInvites(invites: TeamInviteDto[]): TeamInviteDto[] {
  const now = Date.now();
  return invites.filter(
    (invite) =>
      !invite.acceptedAt && !invite.revokedAt && new Date(invite.expiresAt).getTime() > now,
  );
}

/**
 * `/dashboard/setup/oncall`: from nothing to a page that rings, in four
 * steps. `?team=<id>` continues that team; without it, an owner's team that
 * has no rotation yet is continued, and `?new=1` always starts a new one.
 */
export function OncallRecipe() {
  const { teams, teamsError, refreshTeams } = useDashboard();
  const [params] = useSearchParams();
  const list = Array.isArray(teams) ? teams : [];
  const requested = params.get("team");
  const startNew = params.get("new") === "1";
  const team = list.find((item) => item.id === requested) ?? null;
  const data = useOncallSetupData(team);

  if (teams === null && !teamsError) {
    return (
      <p className="text-small text-fg-muted" role="status">
        Loading…
      </p>
    );
  }
  if (teams === null && teamsError) {
    return (
      <RecipePage
        description="One person is on call. A page rings their iPhone until they acknowledge it, and the next person is paged if they don't."
        title="On-call for your team"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-edge bg-band px-4 py-3.5 sm:px-5"
          role="alert"
        >
          <p className="min-w-0 flex-1 text-small text-critical-fg">{teamsError}</p>
          <Button onClick={() => void refreshTeams()} size="sm" variant="secondary">
            Try again
          </Button>
        </div>
      </RecipePage>
    );
  }
  // Nothing asked for: pick up the team that still needs a rotation, if there is one.
  const resume = !requested && !startNew ? teamToSetUp(list) : null;
  if (resume) {
    return (
      <Navigate replace to={`/dashboard/setup/oncall?team=${encodeURIComponent(resume.id)}`} />
    );
  }

  return (
    <RecipePage
      description="One person is on call. A page rings their iPhone until they acknowledge it, and the next person is paged if they don't."
      title="On-call for your team"
    >
      <OncallSetup data={data} team={team} />
    </RecipePage>
  );
}

/**
 * The four steps, shared by the recipe's own screen and a new team's Now.
 * Every step reads real data: the team, who has joined, the rotation, and a
 * page that someone acknowledged.
 */
export function OncallSetup({
  team,
  data,
  embedded = false,
  onChanged,
}: {
  team: TeamDto | null;
  data: OncallSetupData;
  /** Inside the team's Now: no closing links, and headings one level down. */
  embedded?: boolean;
  /** Something the surrounding screen shows has changed (a group, a page, a member). */
  onChanged?: () => void;
}) {
  const { user, devices } = useDashboard();
  const state = oncallSetupState(team, data, user.id);
  const [, setSkipTick] = useState(0);
  // Keep one-time plaintext invite URLs above collapsible RecipeSteps so opening another step never destroys them.
  const [inviteLinks, setInviteLinks] = useState<
    Record<string, { link: TeamInviteCreateResponse; made: number }>
  >({});
  const manage = team ? canManage(team.role) : true;
  const members = data.members ?? [];
  const groups = data.groups ?? [];
  const group = groups[0] ?? null;
  const hasPhone = (devices ?? []).some((device) => device.active);
  const signedOutPhone = (devices?.length ?? 0) > 0 && !hasPhone;
  const currentInvite = team ? (inviteLinks[team.id] ?? null) : null;

  // Watch for the things other people do: someone joining, someone acknowledging.
  usePoll(
    () => {
      void data.reloadMembers();
      void data.reloadInvites();
    },
    Boolean(team) && !state.loading && !state.invited && !state.solo,
    3000,
  );
  // A ring acknowledged on the iPhone, or in another tab, shows up on the viewer's member row.
  usePoll(
    () => {
      void data.reloadMembers();
      void data.reloadPages();
      void data.reloadGroups();
    },
    Boolean(team) && state.rotation && !state.rung,
    4000,
  );

  if (state.loading) {
    return (
      <p className="text-small text-fg-muted" role="status">
        Loading {team?.name ?? "your team"}…
      </p>
    );
  }

  const others = members.filter((member) => member.userId !== user.id);
  const steps: RecipeStepState[] = [
    {
      key: "team",
      title: "Create your team",
      done: Boolean(team),
      summary: "A team is the people who share on-call. You'll be its owner.",
      result: team ? `${team.name} exists.` : null,
      content: <CreateTeamStep />,
    },
    {
      key: "people",
      title: "Invite people",
      done: state.invited || state.solo,
      summary: "Send a join link to each person who takes turns with you.",
      result: state.invited
        ? `${nameList(others.map((member) => member.name))} ${others.length === 1 ? "has" : "have"} joined.`
        : "Just you for now. Invite people any time from People.",
      content: team ? (
        manage ? (
          <InviteStep
            invites={data.invites ?? []}
            link={currentInvite?.link ?? null}
            made={currentInvite?.made ?? 0}
            onInvited={() => void data.reloadInvites()}
            onLinkCreated={(created) =>
              setInviteLinks((current) => ({
                ...current,
                [team.id]: {
                  link: created,
                  made: (current[team.id]?.made ?? 0) + 1,
                },
              }))
            }
            onSolo={() => {
              skippedInvites.add(team.id);
              setSkipTick((value) => value + 1);
            }}
            team={team}
          />
        ) : (
          <p className="text-small text-fg-muted">An owner or admin invites people.</p>
        )
      ) : null,
    },
    {
      key: "rotation",
      title: "Start the rotation",
      done: state.rotation,
      summary: "Who takes turns being on call, and who is paged if they don't answer.",
      result: group
        ? group.current
          ? `${group.name}: ${group.current.person.name} is on call until ${formatDateTime(group.current.endsAt)}.`
          : `${group.name} is running.`
        : null,
      content: team ? (
        data.groups === null && data.groupsError ? (
          <div className="flex flex-wrap items-center justify-between gap-3" role="alert">
            <p className="min-w-0 flex-1 text-small text-critical-fg">{data.groupsError}</p>
            <Button onClick={() => void data.reloadGroups()} size="sm" variant="secondary">
              Try again
            </Button>
          </div>
        ) : manage ? (
          <RotationStep
            groups={groups}
            members={members}
            onCreated={async () => {
              await data.reloadGroups();
              onChanged?.();
            }}
            team={team}
            viewerId={user.id}
          />
        ) : (
          <p className="text-small text-fg-muted">An owner or admin sets the rotation.</p>
        )
      ) : null,
    },
    {
      key: "ring",
      title: "Ring me",
      done: state.rung,
      summary:
        "Prove Sidetone reaches you: your iPhone rings until you acknowledge it. Nobody else is paged.",
      result: state.rangAt ? (
        `Your iPhone rang and you acknowledged it ${relativeTime(state.rangAt)}.`
      ) : state.proven ? (
        <ProvenResult page={state.proven} />
      ) : null,
      content:
        team && group ? (
          <RingMeStep
            email={user.email}
            embedded={embedded}
            group={group}
            hasPhone={hasPhone}
            signedOutPhone={signedOutPhone}
            onProven={() => {
              void data.reloadMembers();
              onChanged?.();
            }}
          />
        ) : team ? (
          <p className="text-small text-fg-muted">
            Start the rotation first, so there is a group to ring you from.
          </p>
        ) : null,
    },
  ];

  const base = team ? `/dashboard/teams/${encodeURIComponent(team.id)}` : null;
  return (
    <>
      {data.groupsError ? (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-critical/30 bg-band px-4 py-3 text-small text-critical-fg sm:px-5"
          role="alert"
        >
          <p className="min-w-0 flex-1">{data.groupsError}</p>
          <Button onClick={() => void data.reloadGroups()} size="sm" variant="secondary">
            Try again
          </Button>
        </div>
      ) : null}
      <RecipeSteps headingLevel={embedded ? 3 : 2} steps={steps} />
      {!embedded && state.complete && base ? (
        <RecipeDone
          lead="Next, connect what should page you. A source is one address for Grafana, Datadog, a script or anything else, with a test alert to prove it works."
          title={`${team?.name ?? "Your team"} is on call`}
        >
          <Link
            className={buttonStyles({ variant: "primary" })}
            to={`${base}/sources?new=1${group ? `&group=${encodeURIComponent(group.id)}` : ""}`}
          >
            Connect a source
          </Link>
          <Link className={buttonStyles({ variant: "secondary" })} to={base}>
            Open Now
          </Link>
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}
      {embedded ? null : (
        <AskAgent
          prompt={
            team
              ? `In my Sidetone team "${team.name}" (${team.id}): ${
                  state.rotation
                    ? ""
                    : `create an on-call group called "${GROUP_NAME}" with every member in a weekly rotation that hands off at ${HANDOFF} ${browserTimeZone()}, then `
                }${state.invited ? "" : "give me an invite link for each teammate I name, then "}send a test page to the on-call group and tell me who it rang.`
              : `Set up on-call for me in Sidetone: create a team called "${suggestTeamName(user)}", add an on-call group called "${GROUP_NAME}" with me in a weekly rotation that hands off at ${HANDOFF} ${browserTimeZone()}, give me an invite link for each teammate I name, then send a test page to the group.`
          }
        />
      )}
    </>
  );
}

function CreateTeamStep() {
  const { user, setTeams } = useDashboard();
  const navigate = useNavigate();
  const [name, setName] = useState(() => suggestTeamName(user));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { team } = await api.createTeam({ name: name.trim() });
      setTeams((current) =>
        [...(Array.isArray(current) ? current : []), team].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      navigate(`/dashboard/setup/oncall?team=${encodeURIComponent(team.id)}`, { replace: true });
    } catch (err) {
      setError(errorMessage(err, "Could not create the team"));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <label className="block text-small font-medium text-fg" htmlFor="oncall-team-name">
        Team name
      </label>
      <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
        <Input
          className="min-w-0 flex-1 basis-56"
          id="oncall-team-name"
          maxLength={TEAM_NAME_MAX_CHARS}
          onChange={(event) => setName(event.target.value)}
          required
          value={name}
        />
        <Button disabled={name.trim().length === 0} loading={busy} type="submit" variant="primary">
          Create team
        </Button>
      </div>
      <p className="mt-1.5 text-micro text-fg-muted">
        Your company, or the group that shares on-call. You can rename it later.
      </p>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

function InviteStep({
  team,
  invites,
  link,
  made,
  onInvited,
  onLinkCreated,
  onSolo,
}: {
  team: TeamDto;
  invites: TeamInviteDto[];
  link: TeamInviteCreateResponse | null;
  made: number;
  onInvited: () => void;
  onLinkCreated: (created: TeamInviteCreateResponse) => void;
  onSolo: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      onLinkCreated(await api.createTeamInvite(team.id, { role: "member" }));
      onInvited();
    } catch (err) {
      setError(errorMessage(err, "Could not create the invite link"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {link ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
          <QrCode label={`QR code for a link to join ${team.name}`} size={132} value={link.url} />
          <div className="min-w-0 flex-1 basis-60">
            <p className="text-body font-medium text-fg">
              {made > 1
                ? "Send this new link to the next person."
                : "Send this link to one teammate."}
            </p>
            <CopyField className="mt-2" value={link.url} />
            <p className="mt-2 text-small text-pretty text-fg-muted tabular-nums">
              It lets one person join as a member and expires{" "}
              {relativeFuture(link.invite.expiresAt)}. It's only shown here, so copy it now. Someone
              beside you can scan the code instead.
              {made > 1 ? " The links you made before still work." : ""}
            </p>
            <Button
              className="mt-3"
              loading={busy}
              onClick={() => void create()}
              variant="secondary"
            >
              Create a link for someone else
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <Button loading={busy} onClick={() => void create()} variant="primary">
            Create an invite link
          </Button>
          <Link
            className={buttonStyles({ variant: "secondary" })}
            to={`/dashboard/teams/${encodeURIComponent(team.id)}/people?invite=1`}
          >
            Invite by email
          </Link>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {link || invites.length > 0 ? (
        <Listening className="mt-4 tabular-nums">
          {invites.length > 1 ? `${invites.length} invites are out. ` : ""}
          Waiting for someone to join…
        </Listening>
      ) : null}
      <p className="mt-4 text-small text-fg-muted">
        On your own for now?{" "}
        <button className="link" onClick={onSolo} type="button">
          Skip this and add people later
        </button>
        .
      </p>
    </div>
  );
}

function RotationStep({
  team,
  members,
  groups,
  viewerId,
  onCreated,
}: {
  team: TeamDto;
  members: TeamMemberDto[];
  groups: OncallGroupDto[];
  viewerId: string;
  onCreated: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timezone = browserTimeZone();
  // The person setting it up goes first, so they are on call for the test page.
  const order = [...members].sort(
    (a, b) => Number(b.userId === viewerId) - Number(a.userId === viewerId),
  );

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.createOncallGroup(team.id, {
        name: GROUP_NAME,
        rotation: {
          memberIds: order.map((member) => member.userId),
          period: "weekly",
          handoffAt: HANDOFF,
          timezone,
        },
      });
      await onCreated();
    } catch (err) {
      setError(errorMessage(err, "Could not start the rotation"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <KeyValueList>
        <KeyValueRow
          label="On call, in turn"
          value={
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <PersonStack max={6} people={order} />
              <span className="min-w-0 text-pretty">
                {nameList(
                  order.map((member) => (member.userId === viewerId ? "you" : member.name)),
                )}
              </span>
            </span>
          }
        />
        <KeyValueRow
          label="Shifts change"
          value={
            <>
              Every week at 9:00 AM{" "}
              <span className="text-fg-muted">({timezone.replaceAll("_", " ")})</span>
            </>
          }
        />
        <KeyValueRow
          label="If nobody acknowledges"
          value={
            order.length > 1
              ? "The next person after 5 min, then everyone after 10 more."
              : "It keeps ringing you. Add people and they are paged next."
          }
        />
      </KeyValueList>
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <Button loading={busy} onClick={() => void start()} variant="primary">
          Start this rotation
        </Button>
        <Button disabled={busy} onClick={() => setEditing(true)} variant="secondary">
          Change it first
        </Button>
      </div>
      {order.length > 1 ? (
        <p className="mt-3 text-small text-pretty text-fg-muted">
          Sidetone tells everyone you put on the rotation, on their iPhones.
        </p>
      ) : null}
      <ErrorText>{error}</ErrorText>
      {editing ? (
        <GroupModal
          group={null}
          groups={groups}
          initialName={GROUP_NAME}
          members={order}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void onCreated();
          }}
          teamId={team.id}
        />
      ) : null}
    </div>
  );
}

function RingMeStep({
  group,
  hasPhone,
  signedOutPhone,
  email,
  embedded,
  onProven,
}: {
  group: OncallGroupDto;
  hasPhone: boolean;
  signedOutPhone: boolean;
  email: string;
  /** On the team's Now, which already shows how to get the app at the top. */
  embedded: boolean;
  onProven: () => void;
}) {
  const { refreshDevices } = useDashboard();
  const { ring, busy, error, start, stop } = useRingMe(onProven);
  usePoll(refreshDevices, !hasPhone, 3000);

  return (
    <div>
      {hasPhone ? null : embedded ? (
        <p className="mb-4 text-table text-pretty text-warning">
          {signedOutPhone
            ? "Your iPhone is signed out, so there is nothing to ring. Open Sidetone and sign in again."
            : "No iPhone is signed in to your account yet, so there is nothing to ring. Get the app first: the code is at the top of this page."}
        </p>
      ) : (
        <div className="sunk mb-4 rounded-control bg-pit p-4">
          <p className="mb-3 flex items-start gap-2 text-small text-pretty text-fg">
            <StatusDot className="mt-1.5" tone="warning" />
            <span>
              {signedOutPhone
                ? "Your iPhone is signed out, so there is nothing to ring. Open Sidetone and sign in again."
                : "No iPhone is signed in to your account yet, so there is nothing to ring. Get the app first."}
            </span>
          </p>
          {signedOutPhone ? <SignedOutPhoneHint email={email} /> : <GetTheApp email={email} />}
          <Listening className="mt-4">Waiting for your iPhone to sign in…</Listening>
        </div>
      )}
      {ring.stage === "ringing" || ring.stage === "acknowledged" ? (
        <RingStatus busy={busy} groupName={group.name} onStop={() => void stop()} ring={ring} />
      ) : (
        <>
          <p className="text-table text-pretty text-fg-muted">
            Your iPhone rings the way a real page does, until you acknowledge it. Only you get it:
            nobody else is paged, and it isn't added to the team's pages.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <Button
              disabled={!hasPhone}
              loading={busy}
              onClick={() => void start(group.id)}
              variant="primary"
            >
              {ring.stage === "stopped" ? "Ring again" : "Ring my iPhone"}
            </Button>
          </div>
          <div className="mt-3 empty:hidden">
            <RingStatus busy={busy} groupName={group.name} onStop={() => void stop()} ring={ring} />
          </div>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

function ProvenResult({ page }: { page: OncallPageDto }) {
  const acked = Boolean(page.acknowledgedAt);
  const who = acked ? page.acknowledgedBy?.name : (page.resolvedVia ?? page.resolvedBy?.name);
  const at = page.acknowledgedAt ?? page.resolvedAt;
  const took = at
    ? durationLabel(new Date(at).getTime() - new Date(page.createdAt).getTime())
    : null;
  return (
    <>
      “{page.title}” was {acked ? "acknowledged" : "resolved"}
      {who ? ` by ${who}` : ""}
      {took ? ` after ${took}` : ""}.
    </>
  );
}
