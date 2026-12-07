import type {
  MemberReadinessDto,
  OncallGroupDto,
  TeamDto,
  TeamInviteCreateResponse,
  TeamInviteDto,
  TeamMemberDto,
  TeamRole,
} from "@hark/contracts";
import { useCallback, useEffect, useId, useState } from "react";
import { api } from "../../lib/api";
import { canManage, ROLE_LABELS, withArticle } from "../../lib/teams";
import {
  Avatar,
  Badge,
  Button,
  CopyField,
  Dialog,
  DialogFooter,
  Field,
  FormError,
  Input,
  PageHeader,
  Select,
  StatusDot,
  type Tone,
} from "../../ui";
import { useConfirm } from "../ConfirmDialog";
import {
  errorMessage,
  LIST_PANEL,
  nameList,
  relativeFuture,
  relativeTime,
  SECTION,
  SectionHeading,
} from "../DashboardKit";
import { QrCode } from "../dashboard/QrCode";
import { RingStatus, useRingMe } from "../dashboard/RingMe";

/** Whether a page can reach someone, in a few words; `null` when the server doesn't say. */
function reach(
  readiness: MemberReadinessDto | undefined,
): { tone: Tone; label: string; detail: string } | null {
  if (!readiness) return null;
  if (readiness.devices === 0) {
    return { tone: "warning", label: "No iPhone signed in", detail: "A page has nowhere to ring" };
  }
  if (readiness.criticalAlerts === "denied" || readiness.criticalAlerts === "notDetermined") {
    return {
      tone: "warning",
      label: "Critical Alerts are off",
      detail: "A page may not ring through silent mode or a Focus",
    };
  }
  if (readiness.lastTestAcknowledgedAt) {
    return {
      tone: "ok",
      label: "Reachable",
      detail: `Acknowledged a test ring ${relativeTime(readiness.lastTestAcknowledgedAt)}`,
    };
  }
  return { tone: "neutral", label: "iPhone signed in", detail: "No test ring yet" };
}

/**
 * The People screen: members with their roles and whether a page can reach
 * each of them, pending invites and the invite dialog. The viewer's own row
 * can ring their iPhone to prove it.
 */
export function MembersSection({
  team,
  members,
  groups,
  hasPhone,
  viewerId,
  onChanged,
  startInviting = false,
  banner,
}: {
  team: TeamDto;
  members: TeamMemberDto[];
  /** The team's on-call groups; a ring needs one to come from. `null` while loading. */
  groups: OncallGroupDto[] | null;
  /** The viewer has an iPhone signed in, so there is something to ring. */
  hasPhone: boolean;
  viewerId: string;
  onChanged: () => Promise<void> | void;
  /** Open the invite dialog straight away (the setup steps link here). */
  startInviting?: boolean;
  /** Optional notice rendered directly below the People page header. */
  banner?: React.ReactNode;
}) {
  const manage = canManage(team.role);
  const [invites, setInvites] = useState<TeamInviteDto[] | null>(null);
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(startInviting);
  useEffect(() => {
    if (startInviting) setInviting(true);
  }, [startInviting]);
  const [reveal, setReveal] = useState<TeamInviteCreateResponse | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const ringer = useRingMe(() => void onChanged());
  // Ring from a group the viewer takes turns in, when there is one.
  const ringGroup =
    groups?.find((group) => group.rotation.members.some((person) => person.userId === viewerId)) ??
    groups?.[0] ??
    null;
  const unreachable = members.filter(
    (member) => member.userId !== viewerId && member.readiness?.devices === 0,
  );

  const loadInvites = useCallback(async () => {
    if (!manage) return;
    try {
      const { invites } = await api.listTeamInvites(team.id);
      const now = Date.now();
      setInvites(
        invites.filter(
          (invite) => !invite.acceptedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > now,
        ),
      );
      setInvitesError(null);
    } catch (err) {
      setInvitesError(errorMessage(err, "Could not load pending invites"));
    }
  }, [manage, team.id]);

  useEffect(() => {
    void loadInvites();
  }, [loadInvites]);

  const run = async (id: string, action: () => Promise<unknown>, failure: string) => {
    setBusyId(id);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, failure));
    } finally {
      setBusyId(null);
    }
  };

  const changeRole = (member: TeamMemberDto, role: TeamRole) =>
    run(
      member.userId,
      () => api.updateTeamMember(team.id, member.userId, { role }),
      "Could not change this role",
    );

  const transfer = async (member: TeamMemberDto) => {
    const confirmed = await confirm({
      title: "Transfer ownership",
      message: `Make ${member.name} the owner of ${team.name}? You'll become an admin, and only the new owner can delete the team or transfer it again.`,
      confirmLabel: "Transfer ownership",
      destructive: true,
    });
    if (!confirmed) return;
    await run(
      member.userId,
      () => api.updateTeamMember(team.id, member.userId, { role: "owner" }),
      "Could not transfer ownership",
    );
  };

  const remove = async (member: TeamMemberDto) => {
    const confirmed = await confirm({
      title: "Remove member",
      message: `Remove ${member.name} from ${team.name}? They lose access to team apps and leave every on-call rotation.`,
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!confirmed) return;
    await run(
      member.userId,
      () => api.removeTeamMember(team.id, member.userId),
      "Could not remove this member",
    );
  };

  const revoke = async (invite: TeamInviteDto) => {
    setBusyId(invite.id);
    setError(null);
    try {
      await api.revokeTeamInvite(team.id, invite.id);
      setInvites((current) => current?.filter((item) => item.id !== invite.id) ?? current);
    } catch (err) {
      setError(errorMessage(err, "Could not revoke this invite"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <PageHeader
        actions={
          manage ? (
            <Button onClick={() => setInviting(true)} variant="primary">
              Invite people
            </Button>
          ) : null
        }
        description={`${members.length} ${members.length === 1 ? "person" : "people"} in ${team.name}. Owners and admins manage invites and on-call.`}
        title="People"
      />

      {banner}

      {unreachable.length > 0 ? (
        <p className="mb-4 flex items-baseline gap-2 text-small text-pretty text-fg-muted">
          <StatusDot className="translate-y-[-1px]" tone="warning" />
          <span>
            <span className="font-medium text-fg">
              {nameList(unreachable.map((member) => member.name))}
            </span>{" "}
            {unreachable.length === 1 ? "has" : "have"} no iPhone signed in, so a page can't ring{" "}
            {unreachable.length === 1 ? "them" : "any of them"}. They need Sidetone on their iPhone,
            signed in with the account that joined this team.
          </span>
        </p>
      ) : null}

      <ul className={LIST_PANEL}>
        {members.map((member) => {
          const self = member.userId === viewerId;
          const busy = busyId === member.userId;
          const editable = manage && !self && member.role !== "owner";
          const state = reach(member.readiness);
          return (
            <li
              className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3.5"
              key={member.userId}
            >
              <Avatar image={member.image} name={member.name} size="md" />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-center gap-2 text-table">
                  <span className="truncate font-medium text-fg">{member.name}</span>
                  {self ? (
                    <Badge dot={false} tone="neutral">
                      You
                    </Badge>
                  ) : null}
                </p>
                <p className="truncate text-small text-fg-muted">{member.email}</p>
              </div>
              {state ? (
                <div className="min-w-0 basis-full pl-12 sm:basis-64 sm:pl-0">
                  <Badge tone={state.tone}>{state.label}</Badge>
                  <p className="mt-1 text-micro text-pretty text-fg-muted">{state.detail}</p>
                </div>
              ) : null}
              <div className="flex w-full flex-wrap items-center gap-2 pl-12 sm:w-auto sm:shrink-0 sm:justify-end sm:pl-0">
                {self && ringGroup ? (
                  <Button
                    className="min-w-[5.5rem]"
                    disabled={!hasPhone || ringer.ring.stage === "ringing"}
                    loading={ringer.busy}
                    onClick={() => void ringer.start(ringGroup.id)}
                    size="sm"
                    title={hasPhone ? undefined : "Sign in to Sidetone on your iPhone first"}
                    variant="secondary"
                  >
                    {ringer.ring.stage === "ringing" ? "Ringing…" : "Ring me"}
                  </Button>
                ) : null}
                {editable ? (
                  <Select
                    aria-label={`Role for ${member.name}`}
                    className="w-[7.5rem]"
                    disabled={busy}
                    onChange={(event) => void changeRole(member, event.target.value as TeamRole)}
                    size="sm"
                    value={member.role}
                  >
                    <option value="admin">Admin</option>
                    <option value="member">Member</option>
                  </Select>
                ) : (
                  <Badge
                    dot={member.role === "owner"}
                    tone={member.role === "owner" ? "info" : "neutral"}
                  >
                    {ROLE_LABELS[member.role]}
                  </Badge>
                )}
                {team.role === "owner" && !self ? (
                  <Button
                    disabled={busy}
                    onClick={() => void transfer(member)}
                    size="sm"
                    variant="secondary"
                  >
                    Make owner
                  </Button>
                ) : null}
                {editable ? (
                  <Button
                    disabled={busy}
                    onClick={() => void remove(member)}
                    size="sm"
                    variant="danger"
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
              {self && ringGroup && (ringer.ring.stage !== "idle" || ringer.error) ? (
                <div className="basis-full sm:pl-12">
                  <RingStatus
                    busy={ringer.busy}
                    groupName={ringGroup.name}
                    onStop={() => void ringer.stop()}
                    ring={ringer.ring}
                  />
                  <FormError className="mt-2" message={ringer.error} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {manage && invites && invites.length > 0 ? (
        <div className="mt-6">
          <h3 className="mb-3 text-[15px] leading-5 font-medium text-fg">Pending invites</h3>
          <ul className={LIST_PANEL}>
            {invites.map((invite) => (
              <li className="flex items-center gap-3 py-3.5" key={invite.id}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-table font-medium text-fg">
                    {invite.email ?? "Invite link, for one person"}
                  </p>
                  <p className="truncate text-small text-fg-muted">
                    {ROLE_LABELS[invite.role]} · invited by {invite.invitedBy} · expires{" "}
                    {relativeFuture(invite.expiresAt)}
                  </p>
                </div>
                <Button
                  className="shrink-0"
                  loading={busyId === invite.id}
                  onClick={() => void revoke(invite)}
                  size="sm"
                  variant="danger"
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <FormError className="mt-3" message={error ?? invitesError} />

      {inviting ? (
        <InviteModal
          onClose={() => setInviting(false)}
          onCreated={(response) => {
            setInviting(false);
            setReveal(response);
            setInvites((current) => [
              response.invite,
              ...(current ?? []).filter((item) => item.id !== response.invite.id),
            ]);
          }}
          team={team}
        />
      ) : null}

      {reveal ? (
        <Dialog
          description={`Copy it now; it's only shown once. It joins ${team.name} as ${withArticle(reveal.invite.role)} and expires ${relativeFuture(reveal.invite.expiresAt)}.`}
          footer={
            <DialogFooter>
              <Button onClick={() => setReveal(null)} variant="primary">
                Done
              </Button>
            </DialogFooter>
          }
          onClose={() => setReveal(null)}
          open
          size="md"
          title={reveal.invite.email ? `Invite for ${reveal.invite.email}` : "Invite link ready"}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <QrCode label="QR code for invite link" size={112} value={reveal.url} />
            <div className="min-w-0 flex-1">
              <CopyField label="Invite link" value={reveal.url} />
            </div>
          </div>
        </Dialog>
      ) : null}

      {dialog}
    </div>
  );
}

function InviteModal({
  team,
  onClose,
  onCreated,
}: {
  team: TeamDto;
  onClose: () => void;
  onCreated: (response: TeamInviteCreateResponse) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formId = useId();
  const emailId = useId();
  const roleId = useId();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const trimmed = email.trim();
      onCreated(
        await api.createTeamInvite(team.id, { role, ...(trimmed ? { email: trimmed } : {}) }),
      );
    } catch (err) {
      setError(errorMessage(err, "Could not create the invite"));
      setBusy(false);
    }
  };

  return (
    <Dialog
      busy={busy}
      description="You'll get a join link to send. It expires in 7 days."
      footer={
        <DialogFooter>
          <Button disabled={busy} onClick={onClose} variant="secondary">
            Cancel
          </Button>
          <Button form={formId} loading={busy} type="submit" variant="primary">
            Create invite
          </Button>
        </DialogFooter>
      }
      onClose={onClose}
      open
      size="md"
      title={`Invite to ${team.name}`}
    >
      <form className="space-y-4" id={formId} onSubmit={submit}>
        <Field
          hint="If they already use Sidetone, their iPhone gets a notification too."
          htmlFor={emailId}
          label="Email"
          optional
        >
          <Input
            autoComplete="off"
            data-autofocus
            id={emailId}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="maya@example.com"
            type="email"
            value={email}
          />
        </Field>
        <Field
          hint={
            role === "admin"
              ? "Uses team apps and also manages members, invites and on-call."
              : "Uses team apps and can be added to on-call rotations."
          }
          htmlFor={roleId}
          label="Role"
        >
          <Select
            className="w-full"
            id={roleId}
            onChange={(event) => setRole(event.target.value as "member" | "admin")}
            value={role}
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </Select>
        </Field>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

/** Leave (members and admins) or delete (owner) at the bottom of the team page. */
export function LeaveOrDelete({
  team,
  onLeft,
}: {
  team: TeamDto;
  onLeft: (kind: "left" | "deleted") => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const owner = team.role === "owner";

  const act = async () => {
    const confirmed = await confirm(
      owner
        ? {
            title: "Delete team",
            message: `Delete ${team.name}? Its apps, invites, on-call groups and pages are removed for everyone. This can't be undone.`,
            confirmLabel: "Delete team",
            destructive: true,
          }
        : {
            title: "Leave team",
            message: `Leave ${team.name}? You lose access to its apps and leave every on-call rotation.`,
            confirmLabel: "Leave team",
            destructive: true,
          },
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      if (owner) await api.deleteTeam(team.id);
      else await api.leaveTeam(team.id);
      onLeft(owner ? "deleted" : "left");
    } catch (err) {
      setError(errorMessage(err, owner ? "Could not delete the team" : "Could not leave the team"));
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="leave-heading" className={SECTION}>
      <SectionHeading
        description={
          owner
            ? "To leave instead, make someone else the owner first."
            : "You can rejoin later with a new invite."
        }
        id="leave-heading"
        title={owner ? "Delete team" : "Leave team"}
      />
      <Button loading={busy} onClick={() => void act()} variant="danger">
        {owner ? "Delete team" : "Leave team"}
      </Button>
      <FormError className="mt-3" message={error} />
      {dialog}
    </section>
  );
}
