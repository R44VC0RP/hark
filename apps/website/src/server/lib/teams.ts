import {
  type CriticalAlertState,
  criticalAlertStateSchema,
  type MemberReadinessDto,
  sanitizeDisplayText,
  type TeamDto,
  type TeamInviteDto,
  type TeamMemberDto,
  type TeamRole,
} from "@hark/contracts";
import { and, asc, count, eq, inArray, isNull, ne } from "drizzle-orm";
import { db } from "../db";
import {
  agentNotification,
  app,
  appMemberState,
  device,
  oncallGroup,
  oncallOverride,
  oncallPreference,
  service,
  team,
  teamInvite,
  teamMember,
  user as userTable,
} from "../db/schema";
import { newId } from "./id";
import { buildPushMessages, sendPushMessages } from "./push";

export type TeamRow = typeof team.$inferSelect;
export type InviteRow = typeof teamInvite.$inferSelect;

const ROLE_RANK: Record<TeamRole, number> = { member: 1, admin: 2, owner: 3 };

export function hasRole(role: TeamRole, minimum: TeamRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export interface Membership {
  team: TeamRow;
  role: TeamRole;
}

/** The team and the user's role in it, or undefined when they are not a member. */
export async function membership(teamId: string, userId: string): Promise<Membership | undefined> {
  const [row] = await db
    .select({ team, role: teamMember.role })
    .from(teamMember)
    .innerJoin(team, eq(team.id, teamMember.teamId))
    .where(and(eq(teamMember.teamId, teamId), eq(teamMember.userId, userId)))
    .limit(1);
  return row ? { team: row.team, role: row.role as TeamRole } : undefined;
}

export async function memberCount(teamId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(teamMember)
    .where(eq(teamMember.teamId, teamId));
  return row?.value ?? 0;
}

export async function memberIds(teamId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: teamMember.userId })
    .from(teamMember)
    .where(eq(teamMember.teamId, teamId));
  return rows.map((row) => row.userId);
}

/** Team-wide "added an app" pushes one person can cause per hour. */
const SHARE_NOTICES_PER_HOUR = 10;
/** Once per app and team per day, so moving an app back and forth can't spam. */
const SHARE_NOTICE_REPEAT_MS = 86_400_000;
const shareNoticeBuckets = new Map<string, { count: number; resetAt: number }>();
const shareNoticesSent = new Map<string, number>();

/**
 * Whether an "added an app" push to the whole team may go out. Each one can
 * reach every member's iPhones, so it is capped per person and per app.
 */
export function shareNoticeAllowed(actorId: string, appId: string, teamId: string): boolean {
  const now = Date.now();
  if (shareNoticesSent.size > 10_000) {
    for (const [key, at] of shareNoticesSent) {
      if (now - at > SHARE_NOTICE_REPEAT_MS) shareNoticesSent.delete(key);
    }
  }
  const key = `${appId}:${teamId}`;
  const last = shareNoticesSent.get(key);
  if (last !== undefined && now - last < SHARE_NOTICE_REPEAT_MS) return false;
  const bucket = shareNoticeBuckets.get(actorId);
  if (!bucket || bucket.resetAt <= now) {
    if (shareNoticeBuckets.size > 10_000) {
      for (const [id, entry] of shareNoticeBuckets) {
        if (entry.resetAt <= now) shareNoticeBuckets.delete(id);
      }
    }
    shareNoticeBuckets.set(actorId, { count: 1, resetAt: now + 3_600_000 });
  } else {
    if (bucket.count >= SHARE_NOTICES_PER_HOUR) return false;
    bucket.count += 1;
  }
  shareNoticesSent.set(key, now);
  return true;
}

export async function toTeamDto(teamRow: TeamRow, role: TeamRole): Promise<TeamDto> {
  const [[members], [apps], [groups]] = await Promise.all([
    db.select({ value: count() }).from(teamMember).where(eq(teamMember.teamId, teamRow.id)),
    db.select({ value: count() }).from(app).where(eq(app.teamId, teamRow.id)),
    db.select({ value: count() }).from(oncallGroup).where(eq(oncallGroup.teamId, teamRow.id)),
  ]);
  const used = members?.value ?? 0;
  return {
    id: teamRow.id,
    name: teamRow.name,
    role,
    memberCount: used,
    appCount: apps?.value ?? 0,
    oncallGroupCount: groups?.value ?? 0,
    // Hark is free: teams have no seat limit. `plan` and `seats` stay for
    // shipped clients, which show a seat-limit notice when `available` is a number.
    plan: "free",
    seats: { used, available: null, billable: 0 },
    createdAt: teamRow.createdAt.toISOString(),
  };
}

export async function listTeams(userId: string): Promise<TeamDto[]> {
  const rows = await db
    .select({ team, role: teamMember.role })
    .from(teamMember)
    .innerJoin(team, eq(team.id, teamMember.teamId))
    .where(eq(teamMember.userId, userId))
    .orderBy(asc(team.name), asc(team.id));
  return Promise.all(rows.map((row) => toTeamDto(row.team, row.role as TeamRole)));
}

function criticalState(value: string | null): CriticalAlertState | null {
  const parsed = criticalAlertStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const CRITICAL_RANK: Record<CriticalAlertState, number> = {
  authorized: 3,
  notDetermined: 2,
  denied: 1,
  unavailable: 0,
};

/** Nothing reported yet: no active iPhone, no Critical Alerts permission, no test ack. */
function blankReadiness(): MemberReadinessDto {
  return { devices: 0, criticalAlerts: null, lastTestAcknowledgedAt: null };
}

/**
 * Readiness for a whole member list in two queries: each person's active
 * iPhones, the best Critical Alerts state among them, and when they last
 * acknowledged a test page.
 */
async function readinessFor(userIds: string[]): Promise<Map<string, MemberReadinessDto>> {
  const readiness = new Map<string, MemberReadinessDto>();
  if (userIds.length === 0) return readiness;
  const [devices, preferences] = await Promise.all([
    db
      .select({ userId: device.userId, criticalAlerts: device.criticalAlerts })
      .from(device)
      .where(
        and(inArray(device.userId, userIds), eq(device.active, true), eq(device.platform, "ios")),
      ),
    db
      .select({
        userId: oncallPreference.userId,
        lastTestAcknowledgedAt: oncallPreference.lastTestAcknowledgedAt,
      })
      .from(oncallPreference)
      .where(inArray(oncallPreference.userId, userIds)),
  ]);
  for (const row of devices) {
    const entry = readiness.get(row.userId) ?? blankReadiness();
    entry.devices += 1;
    const state = criticalState(row.criticalAlerts);
    if (
      state !== null &&
      (entry.criticalAlerts === null || CRITICAL_RANK[state] > CRITICAL_RANK[entry.criticalAlerts])
    ) {
      entry.criticalAlerts = state;
    }
    readiness.set(row.userId, entry);
  }
  for (const row of preferences) {
    const entry = readiness.get(row.userId) ?? blankReadiness();
    entry.lastTestAcknowledgedAt = row.lastTestAcknowledgedAt?.toISOString() ?? null;
    readiness.set(row.userId, entry);
  }
  return readiness;
}

export async function listMembers(teamId: string): Promise<TeamMemberDto[]> {
  const rows = await db
    .select({ member: teamMember, user: userTable })
    .from(teamMember)
    .innerJoin(userTable, eq(userTable.id, teamMember.userId))
    .where(eq(teamMember.teamId, teamId))
    .orderBy(asc(teamMember.joinedAt), asc(userTable.name));
  const readiness = await readinessFor(rows.map(({ user }) => user.id));
  const order: Record<string, number> = { owner: 0, admin: 1, member: 2 };
  return rows
    .map(
      ({ member, user }): TeamMemberDto => ({
        userId: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
        role: member.role as TeamRole,
        joinedAt: member.joinedAt.toISOString(),
        readiness: readiness.get(user.id) ?? blankReadiness(),
      }),
    )
    .sort((a, b) => (order[a.role] ?? 3) - (order[b.role] ?? 3));
}

export async function memberDto(
  teamId: string,
  userId: string,
): Promise<TeamMemberDto | undefined> {
  return (await listMembers(teamId)).find((member) => member.userId === userId);
}

export function toInviteDto(row: InviteRow): TeamInviteDto {
  return {
    id: row.id,
    teamId: row.teamId,
    email: row.email,
    role: row.role as TeamRole,
    invitedBy: row.invitedByName,
    expiresAt: row.expiresAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Moves a team app back to the member who added it, keeping their own sign-in state. */
export function returnAppToAdder(tx: Tx, row: typeof app.$inferSelect) {
  const state = tx
    .select()
    .from(appMemberState)
    .where(and(eq(appMemberState.appId, row.id), eq(appMemberState.userId, row.userId)))
    .get();
  tx.update(app)
    .set({
      teamId: null,
      shareName: state?.shareName ?? row.shareName,
      shareEmail: state?.shareEmail ?? row.shareEmail,
      consentedAt: state ? state.consentedAt : row.consentedAt,
      lastOpenedAt: state ? state.lastOpenedAt : row.lastOpenedAt,
      updatedAt: new Date(),
    })
    .where(eq(app.id, row.id))
    .run();
  tx.delete(appMemberState).where(eq(appMemberState.appId, row.id)).run();
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Revokes the open invites a user minted for a team (they lost the right to invite). */
export function revokeInvitesBy(executor: Tx | typeof db, teamId: string, userId: string): void {
  executor
    .update(teamInvite)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(teamInvite.teamId, teamId),
        eq(teamInvite.invitedByUserId, userId),
        isNull(teamInvite.acceptedAt),
        isNull(teamInvite.revokedAt),
      ),
    )
    .run();
}

/**
 * Removes a member and everything that only made sense while they belonged:
 * their sign-in state for the team's apps (so no further pass is issued),
 * their place in on-call rotations, and their overrides. Their services that
 * page one of the team's groups pass to a remaining member.
 */
export function removeMember(teamId: string, userId: string): boolean {
  return db.transaction((tx) => {
    const removed = tx
      .delete(teamMember)
      .where(and(eq(teamMember.teamId, teamId), eq(teamMember.userId, userId)))
      .returning({ userId: teamMember.userId })
      .all();
    if (removed.length === 0) return false;
    revokeInvitesBy(tx, teamId, userId);
    const teamApps = tx.select({ id: app.id }).from(app).where(eq(app.teamId, teamId));
    tx.delete(appMemberState)
      .where(and(eq(appMemberState.userId, userId), inArray(appMemberState.appId, teamApps)))
      .run();
    const groups = tx.select().from(oncallGroup).where(eq(oncallGroup.teamId, teamId)).all();
    const now = new Date();
    for (const group of groups) {
      if (group.memberIds.includes(userId)) {
        tx.update(oncallGroup)
          .set({ memberIds: group.memberIds.filter((id) => id !== userId), updatedAt: now })
          .where(eq(oncallGroup.id, group.id))
          .run();
      }
    }
    if (groups.length > 0) {
      tx.delete(oncallOverride)
        .where(
          and(
            eq(oncallOverride.userId, userId),
            inArray(
              oncallOverride.groupId,
              groups.map((group) => group.id),
            ),
          ),
        )
        .run();
      // Their services that page a group keep working: the owner takes them,
      // else the longest-serving admin, else the longest-serving member.
      const remaining = tx
        .select({ userId: teamMember.userId, role: teamMember.role })
        .from(teamMember)
        .where(eq(teamMember.teamId, teamId))
        .orderBy(asc(teamMember.joinedAt), asc(teamMember.userId))
        .all();
      const successor =
        remaining.find((member) => member.role === "owner") ??
        remaining.find((member) => member.role === "admin") ??
        remaining[0];
      if (successor) {
        tx.update(service)
          .set({ userId: successor.userId, updatedAt: now })
          .where(
            and(
              eq(service.userId, userId),
              inArray(
                service.oncallGroupId,
                groups.map((group) => group.id),
              ),
            ),
          )
          .run();
      }
    }
    return true;
  });
}

/** Deletes a team; its apps go back to the members who added them. */
export function deleteTeam(teamId: string): boolean {
  return db.transaction((tx) => {
    for (const row of tx.select().from(app).where(eq(app.teamId, teamId)).all()) {
      returnAppToAdder(tx, row);
    }
    const deleted = tx.delete(team).where(eq(team.id, teamId)).returning({ id: team.id }).all();
    return deleted.length > 0;
  });
}

/**
 * Takes a user out of every team before their account is deleted, so no team
 * is left without an owner: a team they are alone in is deleted; a team they
 * own passes to its longest-serving admin, else its longest-serving member;
 * then the usual member cleanup runs (rotations, overrides, app state, their
 * open invites).
 */
export async function releaseTeamsOf(userId: string): Promise<void> {
  const memberships = await db
    .select({ teamId: teamMember.teamId, role: teamMember.role })
    .from(teamMember)
    .where(eq(teamMember.userId, userId));
  for (const { teamId, role } of memberships) {
    const others = await db
      .select({ userId: teamMember.userId, role: teamMember.role })
      .from(teamMember)
      .where(and(eq(teamMember.teamId, teamId), ne(teamMember.userId, userId)))
      .orderBy(asc(teamMember.joinedAt), asc(teamMember.userId));
    if (others.length === 0) {
      deleteTeam(teamId);
      continue;
    }
    if (role === "owner") {
      const successor = others.find((other) => other.role === "admin") ?? others[0];
      if (successor) {
        await db
          .update(teamMember)
          .set({ role: "owner" })
          .where(and(eq(teamMember.teamId, teamId), eq(teamMember.userId, successor.userId)));
      }
    }
    removeMember(teamId, userId);
  }
}

/**
 * "You were put on call" pushes one person's changes can cause per hour. A
 * rotation holds up to 100 people, so one new group stays well inside it.
 */
const ONCALL_NOTICES_PER_HOUR = 200;
const oncallNoticeBuckets = new Map<string, { count: number; resetAt: number }>();

/**
 * Tells people that someone else put them on call: on a group's rotation, or
 * covering a shift. Nobody is told about a change they made themselves, and
 * one person's changes reach at most ONCALL_NOTICES_PER_HOUR people an hour.
 * Never throws: a failed notice must not fail the change that caused it.
 */
export async function sendOncallNotice(input: {
  actor: { id: string; name: string };
  teamId: string;
  groupName: string;
  userIds: string[];
  kind: "rotation" | "override";
}): Promise<void> {
  try {
    const recipients = [...new Set(input.userIds)].filter((id) => id !== input.actor.id);
    if (recipients.length === 0) return;
    const now = Date.now();
    let bucket = oncallNoticeBuckets.get(input.actor.id);
    if (!bucket || bucket.resetAt <= now) {
      if (oncallNoticeBuckets.size > 10_000) {
        for (const [id, entry] of oncallNoticeBuckets) {
          if (entry.resetAt <= now) oncallNoticeBuckets.delete(id);
        }
      }
      bucket = { count: 0, resetAt: now + 3_600_000 };
      oncallNoticeBuckets.set(input.actor.id, bucket);
    }
    const allowed = recipients.slice(0, Math.max(0, ONCALL_NOTICES_PER_HOUR - bucket.count));
    if (allowed.length === 0) return;
    bucket.count += allowed.length;
    const [row] = await db
      .select({ name: team.name })
      .from(team)
      .where(eq(team.id, input.teamId))
      .limit(1);
    const teamName = row?.name ?? "your team";
    await sendNotice(allowed, {
      ...(input.kind === "rotation"
        ? {
            title: `You're on the ${input.groupName} rotation`,
            body: `${input.actor.name} added you in ${teamName}. Open Sidetone to get ready for pages.`,
            // The app opens On Call and offers what is left to set up.
            url: "hark://oncall?setup=1",
          }
        : {
            title: `You're covering ${input.groupName}`,
            body: `${input.actor.name} scheduled you in ${teamName}. Open On Call to see when.`,
            url: "hark://oncall",
          }),
      sourceName: teamName,
      conversationKey: `team-${input.teamId}`,
    });
  } catch (error) {
    console.error("[oncall] Notice failed", error);
  }
}

export interface HarkNotice {
  title: string;
  body: string;
  sourceName: string;
  url?: string;
  appId?: string;
  /** Groups the pushes into one conversation on the phone. */
  conversationKey: string;
}

/**
 * Sends Hark's own notice (an invite, a shared app) to users: one inbox row
 * each, pushed to their active iPhones in the regular webhook shape so a tap
 * opens `url` or the app. Not counted against anyone's allowance.
 */
export async function sendNotice(userIds: string[], notice: HarkNotice): Promise<number> {
  if (userIds.length === 0) return 0;
  // Titles and bodies carry user-chosen names; keep them free of invisible or
  // reordering characters that could disguise a Hark notice.
  notice = {
    ...notice,
    title: sanitizeDisplayText(notice.title),
    body: sanitizeDisplayText(notice.body),
  };
  const now = new Date();
  let accepted = 0;
  for (const userId of userIds) {
    const id = newId("anot");
    await db.insert(agentNotification).values({
      id,
      userId,
      requesterTokenId: null,
      sourceName: notice.sourceName,
      title: notice.title,
      body: notice.body,
      url: notice.url ?? null,
      appId: notice.appId ?? null,
      createdAt: now,
    });
    const devices = await db
      .select({ token: device.expoPushToken })
      .from(device)
      .where(and(eq(device.userId, userId), eq(device.active, true), eq(device.platform, "ios")));
    if (devices.length === 0) continue;
    const result = await sendPushMessages(
      buildPushMessages({
        to: devices.map((row) => row.token),
        eventId: id,
        serviceId: "hark-teams",
        conversationKey: notice.conversationKey,
        ...(notice.appId ? { appId: notice.appId } : {}),
        resolved: {
          title: notice.title,
          body: notice.body,
          ...(notice.url ? { url: notice.url } : {}),
        },
      }),
    );
    if (result.staleTokens.length > 0) {
      await db
        .update(device)
        .set({ active: false })
        .where(inArray(device.expoPushToken, result.staleTokens));
    }
    await db
      .update(agentNotification)
      .set({ acceptedCount: result.accepted })
      .where(eq(agentNotification.id, id));
    accepted += result.accepted;
  }
  return accepted;
}
