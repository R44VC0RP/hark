import type { EventDto, OncallPageDto } from "@hark/contracts";
import { Link, Navigate } from "react-router";
import {
  EmptyState,
  formatDateTime,
  LIST_PANEL,
  PageHeader,
  SECTION,
  SectionHeading,
} from "../../components/DashboardKit";
import { ActivityItem, isFailedEvent, phoneSince } from "../../components/DashboardParts";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import { PendingInvites } from "../../components/dashboard/PendingInvites";
import { OpenPageCard } from "../../components/dashboard/pages";
import { api } from "../../lib/api";
import {
  openPages,
  PERSONAL_WORKSPACE,
  personalWebhooks,
  readWorkspace,
  teamOpenCount,
  useDashboard,
} from "../../lib/dashboard";
import { buttonStyles, CheckIcon, ChevronRightIcon, StatusDot } from "../../ui";
import { RecipeCards } from "./Setup";
import { agentNames, byWhatIsNext, recipeProgress, useSetupFacts } from "./setup/progress";

/**
 * `/dashboard`: reopens the workspace used last. A team's home is its Now
 * screen; Personal (and anyone without a team) gets the overview below. With
 * no choice made yet, a team with unacknowledged pages comes first.
 */
export function DashboardHome() {
  const data = useDashboard();
  const { teams, teamsError } = data;
  if (teams === null && !teamsError) {
    return (
      <p className="text-small text-fg-muted" role="status">
        Loading…
      </p>
    );
  }
  const list = Array.isArray(teams) ? teams : [];
  const last = readWorkspace();
  const team =
    last === PERSONAL_WORKSPACE
      ? null
      : (list.find((item) => item.id === last) ??
        list.find((item) => teamOpenCount(data, item.id).triggered > 0) ??
        list[0] ??
        null);
  if (team) return <Navigate replace to={`/dashboard/teams/${encodeURIComponent(team.id)}`} />;
  return <Overview />;
}

/**
 * The personal home. A new account sees what it can set up, and nothing
 * else; after that it is a calm status summary with whatever is unfinished.
 */
function Overview() {
  const data = useDashboard();
  const facts = useSetupFacts(data);
  const allLoaded =
    data.devices !== null &&
    data.services !== null &&
    data.apiTokens !== null &&
    data.apps !== null;
  const loaded =
    data.devices !== null ||
    data.services !== null ||
    data.apiTokens !== null ||
    data.apps !== null;
  const recipes = recipeProgress(data, facts);
  const untouched =
    allLoaded && (data.devices?.length ?? 0) === 0 && recipes.every((recipe) => recipe.done === 0);
  const unfinished = byWhatIsNext(recipes).filter((recipe) => recipe.done < recipe.total);
  const pages = openPages(data.oncall);
  const firstName = data.user.name?.trim().split(/\s+/)[0];
  const hasPhone = (data.devices ?? []).some((device) => device.active);

  return (
    <div className="max-w-[56rem]">
      <PageHeader
        description={
          !loaded
            ? "Loading your account…"
            : untouched
              ? "What do you want to set up first? Pick any one. Each takes a few steps and ends on your iPhone."
              : "Here's how Sidetone is doing."
        }
        title={
          untouched
            ? `Welcome to Sidetone${firstName ? `, ${firstName}` : ""}`
            : `${greeting()}${firstName ? `, ${firstName}` : ""}`
        }
      />

      <PendingInvites className="mb-5" />

      {pages.length > 0 ? <OpenPages pages={pages} /> : null}

      {loaded ? (
        untouched ? (
          <>
            <RecipeCards recipes={recipes} />
            <div className="mt-5">
              <PhoneStrip />
            </div>
          </>
        ) : (
          <>
            <div className="mb-5 empty:hidden">
              <PhoneStrip quietWhenReady />
            </div>
            {hasPhone ? <StatusStrip /> : null}
            <UpcomingShift />
            {unfinished.length > 0 ? (
              <section aria-labelledby="keep-going-heading" className={SECTION}>
                <SectionHeading
                  action={
                    <Link
                      className="inline-flex items-center gap-1 text-small text-fg-muted t-quick hover:text-fg"
                      to="/dashboard/setup"
                    >
                      Everything you can set up <span aria-hidden="true">→</span>
                    </Link>
                  }
                  id="keep-going-heading"
                  title="Set up more"
                />
                <RecipeCards headingLevel={3} recipes={unfinished} />
              </section>
            ) : null}
            <RecentActivity />
          </>
        )
      ) : null}
    </div>
  );
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return "Good evening";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function OpenPages({ pages }: { pages: OncallPageDto[] }) {
  const { teams, refreshOncall } = useDashboard();
  const teamName = (teamId: string) =>
    Array.isArray(teams) ? teams.find((team) => team.id === teamId)?.name : undefined;

  return (
    <section aria-labelledby="open-pages-heading" className="mb-5">
      <h2 className="sr-only" id="open-pages-heading">
        Open pages
      </h2>
      <ul className="space-y-3">
        {pages.slice(0, 3).map((page) => (
          <OpenPageCard
            context={teamName(page.teamId)}
            key={page.id}
            onAct={async (action) => {
              try {
                await api.updatePage(page.id, action);
              } finally {
                await refreshOncall();
              }
            }}
            page={page}
            to={`/dashboard/teams/${encodeURIComponent(page.teamId)}/pages/${page.id}`}
          />
        ))}
      </ul>
    </section>
  );
}

/** One line: is delivery working, and what is connected. */
function StatusStrip() {
  const data = useDashboard();
  const { devices, events, services } = data;
  const active = devices?.find((device) => device.active);
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  // A request from before the first iPhone signed in had nowhere to go; that isn't a failure.
  const since = phoneSince(devices);
  const failures = (events ?? []).filter(
    (event) => isFailedEvent(event, since) && new Date(event.createdAt).getTime() > dayAgo,
  ).length;
  const agents = agentNames(data).length;
  const serviceCount = personalWebhooks(services).length;
  const warn = failures > 0;

  return (
    <div className="flex items-center gap-3.5 rounded-card border border-edge bg-band px-4 py-3.5 sm:px-5">
      <span
        aria-hidden="true"
        className={
          warn
            ? "grid size-8 shrink-0 place-items-center rounded-full border border-warning/30 bg-track text-warning"
            : "grid size-8 shrink-0 place-items-center rounded-full border border-ok/30 bg-ok-wash text-ok-fg"
        }
      >
        {warn ? (
          <span className="text-small leading-none font-semibold">!</span>
        ) : (
          <CheckIcon className="size-4" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg tabular-nums">
          {warn
            ? `${failures} ${failures === 1 ? "delivery" : "deliveries"} failed in the last 24 hours`
            : "Everything's working"}
        </p>
        <p className="text-small text-pretty text-fg-muted tabular-nums">
          {[
            `${active?.deviceName ?? "Your iPhone"} is receiving`,
            `${serviceCount} ${serviceCount === 1 ? "webhook" : "webhooks"}`,
            `${agents} ${agents === 1 ? "agent" : "agents"} connected`,
          ].join(" · ")}
        </p>
      </div>
      {warn ? (
        <Link
          className={buttonStyles({ variant: "secondary", size: "sm" })}
          to="/dashboard/notifications"
        >
          Review
        </Link>
      ) : null}
    </div>
  );
}

function UpcomingShift() {
  const { oncall } = useDashboard();
  const shift = oncall?.shifts[0];
  if (!shift) return null;
  const now = Date.now();
  const onNow = new Date(shift.startsAt).getTime() <= now && new Date(shift.endsAt).getTime() > now;
  return (
    <Link
      className="group mt-3 flex items-center gap-3.5 rounded-card border border-edge bg-band px-4 py-3.5 t-quick hover:border-edge-strong hover:bg-track sm:px-5"
      to={`/dashboard/teams/${encodeURIComponent(shift.teamId)}/oncall/${shift.groupId}`}
    >
      <StatusDot className="size-2" tone={onNow ? "ok" : "neutral"} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-fg">
          {onNow ? "You're on call" : "Your next shift"} · {shift.groupName}
        </span>
        <span className="block truncate text-small text-fg-muted tabular-nums">
          {shift.teamName} ·{" "}
          {onNow
            ? `until ${formatDateTime(shift.endsAt)}`
            : `${formatDateTime(shift.startsAt)} – ${formatDateTime(shift.endsAt)}`}
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-fg-muted t-quick group-hover:text-fg" />
    </Link>
  );
}

function RecentActivity() {
  const { events, devices } = useDashboard();
  const recent: EventDto[] = (events ?? []).slice(0, 5);
  const since = phoneSince(devices);
  return (
    <section aria-labelledby="recent-heading" className={SECTION}>
      <SectionHeading
        action={
          recent.length > 0 ? (
            <Link
              className="inline-flex items-center gap-1 text-small text-fg-muted t-quick hover:text-fg"
              to="/dashboard/notifications"
            >
              View all <span aria-hidden="true">→</span>
            </Link>
          ) : null
        }
        id="recent-heading"
        title="Recent activity"
      />
      {events === null ? (
        <p className="py-4 text-small text-fg-muted" role="status">
          Loading activity…
        </p>
      ) : null}
      {events?.length === 0 ? (
        <EmptyState title="Nothing has been sent yet">
          Requests to your webhooks show up here.{" "}
          <Link className="link" to="/dashboard/setup/webhook">
            Send the first one
          </Link>
          .
        </EmptyState>
      ) : null}
      {recent.length > 0 ? (
        <ol className={LIST_PANEL}>
          {recent.map((activityEvent) => (
            <ActivityItem activityEvent={activityEvent} key={activityEvent.id} since={since} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}
