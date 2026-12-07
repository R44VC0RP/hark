import type {
  AlarmCreateInput,
  AlarmCreateResult,
  AlarmDto,
  AlarmListFilter,
  AlarmSnoozeMinutes,
  AlarmUpdateInput,
  ApiError,
  ApiTokenCreatedResponse,
  ApiTokenCreateInput,
  ApiTokenDto,
  AppCreateResponse,
  AppDto,
  AppPreviewDto,
  AppShareInput,
  AppSharingInput,
  AskSessionListDto,
  DeviceAuthorizationRequestDto,
  DeviceDto,
  EventDto,
  InboxActivityPageDto,
  InboxInteractionDto,
  InteractionDto,
  InteractionResponseInput,
  LiveActivityDto,
  OncallGroupCreateInput,
  OncallGroupDto,
  OncallGroupUpdateInput,
  OncallOverrideCreateInput,
  OncallPageCreateInput,
  OncallPageCreateResponse,
  OncallPageDto,
  OncallSettingsDto,
  OncallSettingsUpdateInput,
  OncallShiftDto,
  PendingTeamInviteDto,
  ServiceCreatedResponse,
  ServiceCreateInput,
  ServiceDto,
  ServiceReceivedDto,
  ServiceUpdateInput,
  TeamCreateInput,
  TeamDto,
  TeamInviteCreateInput,
  TeamInviteCreateResponse,
  TeamInviteDto,
  TeamInvitePreviewDto,
  TeamJoinResponse,
  TeamMemberDto,
  TeamMemberUpdateInput,
  TeamUpdateInput,
} from "@hark/contracts";

export class ApiRequestError extends Error {
  status: number;
  /** Machine-readable discriminator; absent on bare 404s from servers without the route. */
  code?: string;
  issues?: unknown;

  constructor(status: number, body: ApiError) {
    super(body.error);
    this.status = status;
    this.code = body.code;
    this.issues = body.issues;
  }
}

/** A bare 404 means this server does not implement the route at all. */
export function isMissingRoute(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 404 && !error.code;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    headers: { "content-type": "application/json", ...init?.headers },
    ...init,
  });
  const body = (await response.json().catch(() => ({ error: "Request failed" }))) as T & ApiError;
  if (!response.ok) {
    throw new ApiRequestError(response.status, body);
  }
  return body;
}

function send<T>(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<T> {
  return request<T>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const id = encodeURIComponent;

/** A product-email subscription, looked up by the signed link from an email. */
export interface EmailSubscription {
  /** Masked, e.g. `r***@gmail.com`. */
  email: string;
  unsubscribed: boolean;
}

export interface OncallPageListResponse {
  pages: OncallPageDto[];
  nextCursor: string | null;
}

/** `GET /api/oncall/me`: the viewer's upcoming shifts and the open pages that notified them. */
export interface OncallMeResponse {
  shifts: Array<
    OncallShiftDto & { groupId: string; groupName: string; teamId: string; teamName: string }
  >;
  pages: OncallPageDto[];
  settings: OncallSettingsDto;
}

export const api = {
  listApiTokens: () => request<{ tokens: ApiTokenDto[] }>("/api/api-tokens"),
  getDeviceAuthorization: (code: string) =>
    request<{ request: DeviceAuthorizationRequestDto }>(
      `/api/device-authorization/requests/${encodeURIComponent(code)}`,
    ),
  approveDeviceAuthorization: (code: string) =>
    request<{ request: DeviceAuthorizationRequestDto }>(
      `/api/device-authorization/requests/${encodeURIComponent(code)}/approve`,
      { method: "POST" },
    ),
  denyDeviceAuthorization: (code: string) =>
    request<{ request: DeviceAuthorizationRequestDto }>(
      `/api/device-authorization/requests/${encodeURIComponent(code)}/deny`,
      { method: "POST" },
    ),
  createApiToken: (input: ApiTokenCreateInput) =>
    request<ApiTokenCreatedResponse>("/api/api-tokens", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  revokeApiToken: (id: string) =>
    request<{ ok: true }>(`/api/api-tokens/${id}`, { method: "DELETE" }),
  listServices: () => request<{ services: ServiceDto[] }>("/api/services"),
  createService: (input: ServiceCreateInput) =>
    request<ServiceCreatedResponse>("/api/services", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  rotateServiceToken: (id: string) =>
    request<ServiceCreatedResponse>(`/api/services/${id}/rotate`, { method: "POST" }),
  updateService: (id: string, input: ServiceUpdateInput) =>
    request<{ service: ServiceDto }>(`/api/services/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteService: (id: string) => request<{ ok: true }>(`/api/services/${id}`, { method: "DELETE" }),
  /** The newest requests a service received, and what Hark did with each. Owner and team admins only. */
  listServiceReceived: (serviceId: string, limit = 20) =>
    request<{ received: ServiceReceivedDto[] }>(
      `/api/services/${id(serviceId)}/received?limit=${limit}`,
    ),
  /** A team's sources: the services that page one of its on-call groups. */
  listTeamServices: (teamId: string) =>
    request<{ services: ServiceDto[] }>(`/api/teams/${id(teamId)}/services`),
  listDevices: () => request<{ devices: DeviceDto[] }>("/api/devices"),
  removeDevice: (id: string) => request<{ ok: true }>(`/api/devices/${id}`, { method: "DELETE" }),
  listEvents: (limit = 50) => request<{ events: EventDto[] }>(`/api/events?limit=${limit}`),
  listLiveActivities: () => request<{ activities: LiveActivityDto[] }>("/api/activities"),
  /** Everything delivered to the viewer, newest first; `notification:` ids came from an agent. */
  listActivityFeed: (filter: "all" | "notification" | "live_activity" | "response" = "all") =>
    request<InboxActivityPageDto>(`/api/activity-feed?filter=${filter}`),
  listApps: () => request<{ apps: AppDto[] }>("/api/apps"),
  /** The name and icon a site gives itself, to prefill a new app. */
  previewApp: (url: string) => send<AppPreviewDto>("/api/apps/preview", "POST", { url }),
  /** Adds an app to the caller's own apps; the same address again updates its name and icon. */
  createApp: (input: { name: string; url: string; iconUrl?: string }) =>
    send<AppCreateResponse>("/api/apps", "POST", input),
  updateAppSharing: (id: string, input: AppSharingInput) =>
    request<{ app: AppDto }>(`/api/apps/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  revokeApp: (id: string) => request<{ app: AppDto }>(`/api/apps/${id}/revoke`, { method: "POST" }),
  deleteApp: (id: string) => request<{ ok: true }>(`/api/apps/${id}`, { method: "DELETE" }),
  /** Moves an app into a team, or (`teamId: null`) back to the caller's own apps. */
  shareApp: (appId: string, input: AppShareInput) =>
    send<{ app: AppDto }>(`/api/apps/${id(appId)}/share`, "POST", input),

  // Teams
  listTeams: () => request<{ teams: TeamDto[] }>("/api/teams"),
  createTeam: (input: TeamCreateInput) => send<{ team: TeamDto }>("/api/teams", "POST", input),
  getTeam: (teamId: string) =>
    request<{ team: TeamDto; members: TeamMemberDto[] }>(`/api/teams/${id(teamId)}`),
  updateTeam: (teamId: string, input: TeamUpdateInput) =>
    send<{ team: TeamDto }>(`/api/teams/${id(teamId)}`, "PATCH", input),
  deleteTeam: (teamId: string) => send<{ ok: true }>(`/api/teams/${id(teamId)}`, "DELETE"),
  leaveTeam: (teamId: string) => send<{ ok: true }>(`/api/teams/${id(teamId)}/leave`, "POST"),
  /** Role `owner` transfers ownership to this member. */
  updateTeamMember: (teamId: string, userId: string, input: TeamMemberUpdateInput) =>
    send<unknown>(`/api/teams/${id(teamId)}/members/${id(userId)}`, "PATCH", input),
  removeTeamMember: (teamId: string, userId: string) =>
    send<unknown>(`/api/teams/${id(teamId)}/members/${id(userId)}`, "DELETE"),
  listTeamInvites: (teamId: string) =>
    request<{ invites: TeamInviteDto[] }>(`/api/teams/${id(teamId)}/invites`),
  createTeamInvite: (teamId: string, input: TeamInviteCreateInput) =>
    send<TeamInviteCreateResponse>(`/api/teams/${id(teamId)}/invites`, "POST", input),
  revokeTeamInvite: (teamId: string, inviteId: string) =>
    send<unknown>(`/api/teams/${id(teamId)}/invites/${id(inviteId)}`, "DELETE"),
  getEmailSubscription: (query: string) =>
    request<EmailSubscription>(`/api/email/subscription?${query}`),
  setEmailSubscription: (query: string, subscribed: boolean) =>
    send<EmailSubscription>(
      `/api/email/${subscribed ? "resubscribe" : "unsubscribe"}?${query}`,
      "POST",
    ),
  getTeamInvite: (code: string) => request<TeamInvitePreviewDto>(`/api/team-invites/${id(code)}`),
  /** Open invites addressed to the signed-in person's email, for teams they aren't on. */
  listPendingInvites: () =>
    request<{ invites: PendingTeamInviteDto[] }>("/api/team-invites/pending"),
  /** Joins by invite ID, for an invite addressed to the signed-in person; no link needed. */
  acceptPendingInvite: (inviteId: string) =>
    send<TeamJoinResponse>(`/api/team-invites/pending/${id(inviteId)}/accept`, "POST"),
  acceptTeamInvite: (code: string) =>
    send<TeamJoinResponse>(`/api/team-invites/${id(code)}/accept`, "POST"),
  listTeamApps: (teamId: string) => request<{ apps: AppDto[] }>(`/api/teams/${id(teamId)}/apps`),

  // On-call
  listOncallGroups: (teamId: string) =>
    request<{ groups: OncallGroupDto[] }>(`/api/teams/${id(teamId)}/oncall`),
  createOncallGroup: (teamId: string, input: OncallGroupCreateInput) =>
    send<{ group: OncallGroupDto }>(`/api/teams/${id(teamId)}/oncall`, "POST", input),
  getOncallGroup: (groupId: string) =>
    request<{ group: OncallGroupDto }>(`/api/oncall/${id(groupId)}`),
  updateOncallGroup: (groupId: string, input: OncallGroupUpdateInput) =>
    send<{ group: OncallGroupDto }>(`/api/oncall/${id(groupId)}`, "PATCH", input),
  deleteOncallGroup: (groupId: string) => send<unknown>(`/api/oncall/${id(groupId)}`, "DELETE"),
  getMyOncall: () => request<OncallMeResponse>("/api/oncall/me"),
  /** Rings only the caller's own devices, to prove Hark reaches them. It never pages anyone else. */
  ringMe: (groupId: string) =>
    send<OncallPageCreateResponse>("/api/oncall/test-page", "POST", { groupId }),
  /** The signed-in person's paging preferences; they apply in every group. */
  getOncallSettings: () => request<{ settings: OncallSettingsDto }>("/api/oncall/settings"),
  updateOncallSettings: (input: OncallSettingsUpdateInput) =>
    send<{ settings: OncallSettingsDto }>("/api/oncall/settings", "PATCH", input),
  addOncallOverride: (groupId: string, input: OncallOverrideCreateInput) =>
    send<{ group: OncallGroupDto }>(`/api/oncall/${id(groupId)}/overrides`, "POST", input),
  removeOncallOverride: (groupId: string, overrideId: string) =>
    send<{ group: OncallGroupDto }>(
      `/api/oncall/${id(groupId)}/overrides/${id(overrideId)}`,
      "DELETE",
    ),
  createOncallPage: (groupId: string, input: OncallPageCreateInput) =>
    send<OncallPageCreateResponse>(`/api/oncall/${id(groupId)}/pages`, "POST", input),
  listTeamPages: (
    teamId: string,
    options: { status?: "open" | "all"; cursor?: string; limit?: number; q?: string } = {},
  ) => {
    const query = new URLSearchParams({ status: options.status ?? "open" });
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    if (options.q?.trim()) query.set("q", options.q.trim());
    return request<OncallPageListResponse>(`/api/teams/${id(teamId)}/pages?${query}`);
  },
  getPage: (pageId: string) => request<{ page: OncallPageDto }>(`/api/pages/${id(pageId)}`),
  updatePage: (pageId: string, action: "acknowledge" | "escalate" | "resolve") =>
    send<{ page: OncallPageDto }>(`/api/pages/${id(pageId)}/${action}`, "POST", {}),

  // Alarms
  listAlarms: (status: AlarmListFilter = "upcoming", limit = 50) =>
    request<{ alarms: AlarmDto[] }>(`/api/alarms?status=${status}&limit=${limit}`),
  createAlarm: (input: AlarmCreateInput) => send<AlarmCreateResult>("/api/alarms", "POST", input),
  /** Only `scheduled` and `snoozed` alarms can be edited; send at least one field. */
  updateAlarm: (alarmId: string, input: AlarmUpdateInput) =>
    send<{ alarm: AlarmDto }>(`/api/alarms/${id(alarmId)}`, "PATCH", input),
  dismissAlarm: (alarmId: string) =>
    send<{ alarm: AlarmDto }>(`/api/alarms/${id(alarmId)}/dismiss`, "POST"),
  snoozeAlarm: (alarmId: string, minutes: AlarmSnoozeMinutes) =>
    send<{ alarm: AlarmDto }>(`/api/alarms/${id(alarmId)}/snooze`, "POST", { minutes }),
  cancelAlarm: (alarmId: string) =>
    send<{ alarm: AlarmDto }>(`/api/alarms/${id(alarmId)}`, "DELETE"),

  // Asks
  listAsks: (
    options: { status?: "pending" | "closed" | "all"; project?: string; limit?: number } = {},
  ) => {
    const query = new URLSearchParams();
    if (options.status) query.set("status", options.status);
    if (options.project) query.set("project", options.project);
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    const qs = query.toString();
    return request<AskSessionListDto>(qs ? `/api/asks?${qs}` : "/api/asks");
  },
  getAsk: (askId: string) => request<{ ask: InboxInteractionDto }>(`/api/asks/${id(askId)}`),
  respondToInteraction: (
    interactionId: string,
    input: InteractionResponseInput,
    options?: { keepalive?: boolean },
  ) =>
    request<{ interaction: InteractionDto }>(`/api/interactions/${id(interactionId)}/respond`, {
      method: "POST",
      body: JSON.stringify(input),
      ...(options?.keepalive ? { keepalive: true } : {}),
    }),
};
