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
import { CopyField } from "../../../components/CopyField";
import {
  durationLabel,
  ErrorText,
  errorMessage,
  Field,
  formatDateTime,
  INPUT,
  nameList,
  PersonStack,
  relativeFuture,
} from "../../../components/DashboardKit";
import { GetTheApp, Listening } from "../../../components/dashboard/GetTheApp";
import { QrCode } from "../../../components/dashboard/QrCode";
import {
  AskAgent,
  RecipeDone,
  RecipePage,
  type RecipeStepState,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { GroupModal, usePageOnCall } from "../../../components/team/Oncall";
import { primaryButtonSmall, secondaryButton } from "../../../components/ui";
import { api } from "../../../lib/api";
import { useDashboard, usePoll } from "../../../lib/dashboard";
import { canManage, suggestTeamName, TEAM_NAME_MAX_CHARS } from "../../../lib/teams";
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

/** A team owner chose to start alone; remembered per team in this browser. */
const soloKey = (teamId: string) => `hark.setup.solo.${teamId}`;
function readSolo(teamId: string): boolean {
  try {
    return window.localStorage.getItem(soloKey(teamId)) === "1";
  } catch {
    return false;
  }
}

/** What the steps are worked out from. `null` fields are still loading. */
export interface OncallSetupData {
  members: TeamMemberDto[] | null;
  groups: OncallGroupDto[] | null;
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
export function oncallSetupState(team: TeamDto | null, data: OncallSetupData) {
  const members = data.members ?? [];
  const solo = team ? readSolo(team.id) : false;
  const proven = (data.pages ?? []).find((page) => page.acknowledgedAt || page.resolvedAt) ?? null;
  return {
    loading:
      team !== null && (data.members === null || data.groups === null || data.pages === null),
    invited: members.length > 1,
    solo,
    rotation: (data.groups?.length ?? 0) > 0,
    proven,
    complete:
      team !== null &&
      (members.length > 1 || solo) &&
      (data.groups?.length ?? 0) > 0 &&
      proven !== null,
  };
}

/** Loads a team's members, groups, pages and open invites for the recipe's own screen. */
export function useOncallSetupData(team: TeamDto | null): OncallSetupData {
  const teamId = team?.id ?? null;
  const manage = team ? canManage(team.role) : false;
  const [members, setMembers] = useState<TeamMemberDto[] | null>(null);
  const [groups, setGroups] = useState<OncallGroupDto[] | null>(null);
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
    } catch {
      setGroups((current) => current ?? []);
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
  const { teams } = useDashboard();
  const [params] = useSearchParams();
  const list = Array.isArray(teams) ? teams : [];
  const requested = params.get("team");
  const startNew = params.get("new") === "1";
  const team = list.find((item) => item.id === requested) ?? null;
  const data = useOncallSetupData(team);

  if (teams === null) {
    return (
      <p className="text-ink-faint" role="status">
        Loading…
      </p>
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
  const state = oncallSetupState(team, data);
  const [, setSoloTick] = useState(0);
  const manage = team ? canManage(team.role) : true;
  const members = data.members ?? [];
  const groups = data.groups ?? [];
  const group = groups[0] ?? null;
  const pages = data.pages ?? [];
  const ringing = pages.find((page) => page.status === "triggered") ?? null;
  const hasPhone = (devices ?? []).some((device) => device.active);

  // Watch for the things other people do: someone joining, someone acknowledging.
  usePoll(
    () => {
      void data.reloadMembers();
      void data.reloadInvites();
    },
    Boolean(team) && !state.loading && !state.invited && !state.solo,
    3000,
  );
  usePoll(
    () => {
      void data.reloadPages();
      void data.reloadGroups();
    },
    Boolean(team) && state.rotation && !state.proven,
    2500,
  );

  if (state.loading) {
    return (
      <p className="text-ink-faint" role="status">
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
            onInvited={() => void data.reloadInvites()}
            onSolo={() => {
              try {
                window.localStorage.setItem(soloKey(team.id), "1");
              } catch {
                // Without storage the step simply stays open.
              }
              setSoloTick((value) => value + 1);
            }}
            team={team}
          />
        ) : (
          <p className="text-sm text-ink-muted">An owner or admin invites people.</p>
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
        manage ? (
          <RotationStep
            groups={groups}
            members={members}
            onCreated={() => {
              void data.reloadGroups();
              onChanged?.();
            }}
            team={team}
            viewerId={user.id}
          />
        ) : (
          <p className="text-sm text-ink-muted">An owner or admin sets the rotation.</p>
        )
      ) : null,
    },
    {
      key: "page",
      title: "Send the first page",
      done: Boolean(state.proven),
      summary: "Prove it rings: page whoever is on call and acknowledge it on the iPhone.",
      result: state.proven ? <ProvenResult page={state.proven} /> : null,
      content:
        team && group ? (
          <FirstPageStep
            group={group}
            hasPhone={hasPhone}
            onSent={() => {
              void data.reloadPages();
              onChanged?.();
            }}
            ringing={ringing}
            team={team}
            viewer={{ id: user.id, name: user.name || user.email, email: user.email }}
          />
        ) : team ? (
          <p className="text-sm text-ink-muted">
            Start the rotation first, so there is someone to page.
          </p>
        ) : null,
    },
  ];

  const base = team ? `/dashboard/teams/${encodeURIComponent(team.id)}` : null;
  return (
    <>
      <RecipeSteps headingLevel={embedded ? 3 : 2} steps={steps} />
      {!embedded && state.complete && base ? (
        <RecipeDone title={`${team?.name ?? "Your team"} is on call`}>
          <Link className={secondaryButton} to={base}>
            Open Now
          </Link>
          <Link className={secondaryButton} to={`${base}/sources`}>
            Connect a source
          </Link>
          <Link className={secondaryButton} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}
      {embedded ? null : (
        <AskAgent
          prompt={
            team
              ? `In my Hark team "${team.name}" (${team.id}): ${
                  state.rotation
                    ? ""
                    : `create an on-call group called "${GROUP_NAME}" with every member in a weekly rotation that hands off at ${HANDOFF} ${browserTimeZone()}, then `
                }${state.invited ? "" : "give me an invite link for each teammate I name, then "}send a test page to the on-call group and tell me who it rang.`
              : `Set up on-call for me in Hark: create a team called "${suggestTeamName(user)}", add an on-call group called "${GROUP_NAME}" with me in a weekly rotation that hands off at ${HANDOFF} ${browserTimeZone()}, give me an invite link for each teammate I name, then send a test page to the group.`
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
    <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
      <div className="min-w-0 flex-1 basis-56">
        <Field
          hint="Your company, or the group that shares on-call. You can rename it later."
          label="Team name"
        >
          <input
            className={INPUT}
            maxLength={TEAM_NAME_MAX_CHARS}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
        </Field>
      </div>
      <button
        className={`${primaryButtonSmall} mb-[1.6rem] h-11`}
        disabled={busy || name.trim().length === 0}
        type="submit"
      >
        {busy ? "Creating…" : "Create team"}
      </button>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

function InviteStep({
  team,
  invites,
  onInvited,
  onSolo,
}: {
  team: TeamDto;
  invites: TeamInviteDto[];
  onInvited: () => void;
  onSolo: () => void;
}) {
  // A link lets one person in, so the step hands out one at a time, newest on show.
  const [link, setLink] = useState<TeamInviteCreateResponse | null>(null);
  const [made, setMade] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setLink(await api.createTeamInvite(team.id, { role: "member" }));
      setMade((count) => count + 1);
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
            <p className="text-[15px] text-white">
              {made > 1
                ? "Send this new link to the next person."
                : "Send this link to one teammate."}
            </p>
            <div className="mt-2 rounded-2xl bg-code py-0.5 pr-0.5 pl-4 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]">
              <CopyField label="invite link" value={link.url} />
            </div>
            <p className="mt-2 text-[13px] text-pretty text-ink-faint">
              It lets one person join as a member and expires{" "}
              {relativeFuture(link.invite.expiresAt)}. It's only shown here, so copy it now. Someone
              beside you can scan the code instead.
              {made > 1 ? " The links you made before still work." : ""}
            </p>
            <button
              className={`${secondaryButton} mt-3`}
              disabled={busy}
              onClick={() => void create()}
              type="button"
            >
              {busy ? "Creating…" : "Create a link for someone else"}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button
            className={primaryButtonSmall}
            disabled={busy}
            onClick={() => void create()}
            type="button"
          >
            {busy ? "Creating…" : "Create an invite link"}
          </button>
          <Link
            className={secondaryButton}
            to={`/dashboard/teams/${encodeURIComponent(team.id)}/people?invite=1`}
          >
            Invite by email
          </Link>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {link || invites.length > 0 ? (
        <Listening className="mt-4">
          {invites.length > 1 ? `${invites.length} invites are out. ` : ""}
          Waiting for someone to join…
        </Listening>
      ) : null}
      <p className="mt-4 text-sm text-ink-muted">
        On your own for now?{" "}
        <button
          className="underline underline-offset-4 hover:text-white"
          onClick={onSolo}
          type="button"
        >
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
  onCreated: () => void;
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
      onCreated();
    } catch (err) {
      setError(errorMessage(err, "Could not start the rotation"));
      setBusy(false);
    }
  };

  return (
    <div>
      <dl className="grid gap-x-6 gap-y-2.5 rounded-2xl bg-panel p-4 text-[15px] sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-ink-faint">On call, in turn</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2 text-white">
          <PersonStack max={6} people={order} />
          {nameList(order.map((member) => (member.userId === viewerId ? "you" : member.name)))}
        </dd>
        <dt className="text-ink-faint">Shifts change</dt>
        <dd className="text-white">
          Every week at 9:00 AM{" "}
          <span className="text-ink-muted">({timezone.replaceAll("_", " ")})</span>
        </dd>
        <dt className="text-ink-faint">If nobody acknowledges</dt>
        <dd className="text-white">
          {order.length > 1
            ? "The next person after 5 min, then everyone after 10 more."
            : "It keeps ringing you. Add people and they are paged next."}
        </dd>
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          className={primaryButtonSmall}
          disabled={busy}
          onClick={() => void start()}
          type="button"
        >
          {busy ? "Starting…" : "Start this rotation"}
        </button>
        <button
          className={secondaryButton}
          disabled={busy}
          onClick={() => setEditing(true)}
          type="button"
        >
          Change it first
        </button>
      </div>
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
            onCreated();
          }}
          teamId={team.id}
        />
      ) : null}
    </div>
  );
}

function FirstPageStep({
  team,
  group,
  ringing,
  hasPhone,
  viewer,
  onSent,
}: {
  team: TeamDto;
  group: OncallGroupDto;
  ringing: OncallPageDto | null;
  hasPhone: boolean;
  viewer: { id: string; name: string; email: string };
  onSent: () => void;
}) {
  const page = usePageOnCall({ viewerName: viewer.name, onSent });
  const onCall = group.current?.person ?? null;
  const you = onCall?.userId === viewer.id;
  const who = onCall ? (you ? "you" : onCall.name) : "everyone in the group";

  return (
    <div>
      {you && !hasPhone ? (
        <div className="mb-4 rounded-2xl bg-warn/[0.07] p-4 ring-1 ring-warn/35 ring-inset">
          <p className="mb-3 text-[15px] text-white">
            You're on call, and no iPhone is signed in yet. Get the app first, or the page has
            nowhere to ring.
          </p>
          <GetTheApp email={viewer.email} />
        </div>
      ) : null}
      {ringing ? (
        <div className="rounded-2xl bg-danger-panel p-4 ring-1 ring-danger-line ring-inset">
          <p className="font-medium text-white">“{ringing.title}” is ringing</p>
          <p className="mt-0.5 text-sm text-ink-muted">
            {ringing.notified.length > 0
              ? `Paging ${nameList(ringing.notified.map((person) => person.name))}.`
              : "Paging."}{" "}
            {ringing.nextEscalationAt
              ? `The next step starts ${relativeFuture(ringing.nextEscalationAt)}.`
              : ""}
          </p>
          <Listening className="mt-3">
            Waiting for someone to acknowledge it on their iPhone…
          </Listening>
          <Link
            className={`${secondaryButton} mt-3`}
            to={`/dashboard/teams/${encodeURIComponent(team.id)}/pages/${ringing.id}`}
          >
            Open the page
          </Link>
        </div>
      ) : (
        <>
          <p className="text-[15px] text-pretty text-ink">
            This sends a real page. It rings {who} until someone acknowledges it, and moves on to
            the next step if nobody does.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              className={primaryButtonSmall}
              disabled={page.busy}
              onClick={() => void page.send(group)}
              type="button"
            >
              {page.busy ? "Sending…" : "Page whoever is on call"}
            </button>
            <Link
              className={secondaryButton}
              to={`/dashboard/teams/${encodeURIComponent(team.id)}/sources`}
            >
              Connect a monitoring tool instead
            </Link>
          </div>
        </>
      )}
      <ErrorText>{page.error}</ErrorText>
      {page.dialog}
    </div>
  );
}

function ProvenResult({ page }: { page: OncallPageDto }) {
  const who = page.acknowledgedBy ?? page.resolvedBy;
  const at = page.acknowledgedAt ?? page.resolvedAt;
  const took = at
    ? durationLabel(new Date(at).getTime() - new Date(page.createdAt).getTime())
    : null;
  return (
    <>
      “{page.title}” was {page.acknowledgedAt ? "acknowledged" : "resolved"}
      {who ? ` by ${who.name}` : ""}
      {took ? ` after ${took}` : ""}.
    </>
  );
}
