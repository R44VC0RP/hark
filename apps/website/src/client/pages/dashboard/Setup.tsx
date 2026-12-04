import { Link } from "react-router";
import { PageHeader } from "../../components/DashboardKit";
import {
  AgentsIcon,
  AppsIcon,
  CheckIcon,
  DevicesIcon,
  NotificationsIcon,
  OncallIcon,
} from "../../components/dashboard/icons";
import { IOS_DOWNLOAD_URL } from "../../components/SiteChrome";
import { primaryButtonSmall, secondaryButton } from "../../components/ui";
import { useDashboard } from "../../lib/dashboard";

/**
 * `/dashboard/setup`: one place to start anything Hark can do, reachable from
 * the shell at any time. Each card reads what the account already has, so it
 * says what is done and offers the next step rather than starting over.
 */
export function Setup() {
  const data = useDashboard();
  const { devices, services, apiTokens, mcpClients, apps, teams, createService } = data;
  const phone = devices?.find((device) => device.active) ?? null;
  const serviceCount = services?.length ?? 0;
  const agentCount =
    (mcpClients?.length ?? 0) +
    (apiTokens ?? []).filter((token) => token.revokedAt === null).length;
  const ownApps = (apps ?? []).filter((app) => !app.team).length;
  const teamList = Array.isArray(teams) ? teams : [];
  const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;

  return (
    <div className="max-w-[56rem]">
      <PageHeader
        description="Pick what you want Hark to do. Each one ends with proof on your iPhone."
        title="Set up"
      />

      <div
        className={`mb-5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-3xl px-5 py-4 ring-1 ring-inset ${
          phone ? "bg-white/[0.04] ring-line" : "bg-warn/[0.07] ring-warn/35"
        }`}
      >
        <span
          className={`grid size-9 shrink-0 place-items-center rounded-full ${
            phone ? "bg-mint text-green" : "bg-white/12 text-white"
          }`}
        >
          {phone ? <CheckIcon /> : <DevicesIcon />}
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-medium text-white">
            {devices === null
              ? "Checking for your iPhone…"
              : phone
                ? `${phone.deviceName ?? "Your iPhone"} is signed in`
                : "First, get Hark on your iPhone"}
          </p>
          <p className="text-sm text-ink-muted">
            {phone
              ? "Everything you set up here is delivered to it."
              : "Install the app and sign in with the same Apple or Google account you used here. This ticks itself off when your iPhone shows up."}
          </p>
        </div>
        {devices !== null && !phone ? (
          <a
            className={primaryButtonSmall}
            href={IOS_DOWNLOAD_URL}
            rel="noopener noreferrer"
            target="_blank"
          >
            Get the app
          </a>
        ) : null}
      </div>

      <ul className="grid gap-4 sm:grid-cols-2">
        <SetupCard
          icon={<NotificationsIcon />}
          state={serviceCount > 0 ? plural(serviceCount, "webhook", "webhooks") : null}
          summary="A secret URL you can POST to from CI, a cron job, a monitoring tool or anything else."
          title="Get notified from a webhook"
        >
          <button className={primaryButtonSmall} onClick={createService} type="button">
            {serviceCount > 0 ? "New webhook" : "Create a webhook"}
          </button>
          {serviceCount > 0 ? (
            <Link className={secondaryButton} to="/dashboard/notifications">
              See yours
            </Link>
          ) : null}
        </SetupCard>

        <SetupCard
          icon={<AgentsIcon />}
          state={agentCount > 0 ? `${plural(agentCount, "agent", "agents")} connected` : null}
          summary="Claude Code, OpenCode, Cursor or any agent can notify you, ask for approval and show progress."
          title="Connect an agent"
        >
          <Link className={primaryButtonSmall} to="/dashboard/agents">
            {agentCount > 0 ? "Connect another" : "Connect an agent"}
          </Link>
        </SetupCard>

        <SetupCard
          icon={<AppsIcon />}
          state={ownApps > 0 ? plural(ownApps, "app", "apps") : null}
          summary="Put a small web app or dashboard on your iPhone, already signed in as you."
          title="Add an app"
        >
          <Link className={primaryButtonSmall} to="/dashboard/apps">
            {ownApps > 0 ? "See your apps" : "Add an app"}
          </Link>
        </SetupCard>

        {teams === "unsupported" ? null : (
          <SetupCard
            icon={<OncallIcon />}
            state={teamList.length > 0 ? plural(teamList.length, "team", "teams") : null}
            summary="One person is on call. Pages ring them until they acknowledge, then the next person is paged."
            title="On-call for your team"
          >
            {teamList.map((team) => (
              <Link
                className={secondaryButton}
                key={team.id}
                to={`/dashboard/teams/${encodeURIComponent(team.id)}`}
              >
                Open {team.name}
              </Link>
            ))}
            <Link
              className={teamList.length > 0 ? secondaryButton : primaryButtonSmall}
              to="/dashboard/teams/new"
            >
              {teamList.length > 0 ? "New team" : "Start a team"}
            </Link>
          </SetupCard>
        )}
      </ul>
    </div>
  );
}

function SetupCard({
  icon,
  title,
  summary,
  state,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  summary: string;
  /** What the account already has, when it has any. */
  state: string | null;
  children: React.ReactNode;
}) {
  return (
    <li className="hark-glass flex flex-col rounded-3xl p-5">
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-white">
          {icon}
        </span>
        <h2 className="min-w-0 flex-1 text-[17px] leading-6 font-medium text-white">{title}</h2>
      </div>
      <p className="mt-3 flex-1 text-[15px] text-pretty text-ink-muted">{summary}</p>
      {state ? (
        <p className="mt-3 flex items-center gap-1.5 text-sm text-mint">
          <CheckIcon />
          {state}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">{children}</div>
    </li>
  );
}
