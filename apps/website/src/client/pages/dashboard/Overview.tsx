import type { EventDto, OncallPageDto } from "@hark/contracts";
import { Link, Navigate } from "react-router";
import { EmptyState, formatDateTime, LIST_PANEL } from "../../components/DashboardKit";
import { ActivityItem, isFailedEvent, phoneSince } from "../../components/DashboardParts";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import { CheckIcon } from "../../components/dashboard/icons";
import { PendingInvites } from "../../components/dashboard/PendingInvites";
import { OpenPageCard } from "../../components/dashboard/pages";
import { rowButton, textLink } from "../../components/ui";
import { api } from "../../lib/api";
import {
  openPages,
  PERSONAL_WORKSPACE,
  personalWebhooks,
  readWorkspace,
  teamOpenCount,
  useDashboard,
} from "../../lib/dashboard";
import { RecipeCards } from "./Setup";
import { agentNames, byWhatIsNext, recipeProgress, useSetupFacts } from "./setup/progress";

/**
 * `/dashboard`: reopens the workspace used last. A team's home is its Now
 * screen; Personal (and anyone without a team) gets the overview below. With
 * no choice made yet, a team with unacknowledged pages comes first.
 */
export function DashboardHome() {
  const data = useDashboard();
  const { teams } = data;
  if (teams === null) {
    return (
      <p className="text-ink-faint" role="status">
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
  const loaded =
    data.devices !== null &&
    data.services !== null &&
    data.apiTokens !== null &&
    data.apps !== null;
  const recipes = recipeProgress(data, facts);
  const untouched =
    loaded && (data.devices?.length ?? 0) === 0 && recipes.every((recipe) => recipe.done === 0);
  const unfinished = byWhatIsNext(recipes).filter((recipe) => recipe.done < recipe.total);
  const pages = openPages(data.oncall);
  const firstName = data.user.name?.trim().split(/\s+/)[0];
  const hasPhone = (data.devices ?? []).some((device) => device.active);

  return (
    <div className="max-w-[56rem]">
      <div className="mb-7">
        <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-balance text-white">
          {untouched
            ? `Welcome to Hark${firstName ? `, ${firstName}` : ""}`
            : `${greeting()}${firstName ? `, ${firstName}` : ""}`}
        </h1>
        <p className="mt-1.5 text-pretty text-ink-muted">
          {!loaded
            ? "Loading your account…"
            : untouched
              ? "What do you want to set up first? Pick any one. Each takes a few steps and ends on your iPhone."
              : "Here's how Hark is doing."}
        </p>
      </div>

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
              <section aria-labelledby="keep-going-heading" className="mt-9">
                <div className="mb-3 flex items-center justify-between gap-4">
                  <h2
                    className="text-[17px] leading-6 font-medium text-white"
                    id="keep-going-heading"
                  >
                    Set up more
                  </h2>
                  <Link className={`${textLink} text-sm`} to="/dashboard/setup">
                    Everything you can set up <span aria-hidden="true">→</span>
                  </Link>
                </div>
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
    <div className="hark-glass flex items-center gap-3.5 rounded-3xl px-4 py-3.5 sm:px-5">
      <span
        aria-hidden="true"
        className={`grid size-9 shrink-0 place-items-center rounded-full text-green ${warn ? "bg-warn" : "bg-mint"}`}
      >
        {warn ? <span className="text-[15px] font-semibold">!</span> : <CheckIcon />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-white">
          {warn
            ? `${failures} ${failures === 1 ? "delivery" : "deliveries"} failed today`
            : "Everything's working"}
        </p>
        <p className="text-sm text-ink-muted">
          {[
            `${active?.deviceName ?? "Your iPhone"} is receiving`,
            `${serviceCount} ${serviceCount === 1 ? "webhook" : "webhooks"}`,
            `${agents} ${agents === 1 ? "agent" : "agents"} connected`,
          ].join(" · ")}
        </p>
      </div>
      {warn ? (
        <Link className={`${rowButton} shrink-0`} to="/dashboard/notifications">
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
      className="hark-glass group mt-4 flex items-center gap-3.5 rounded-3xl px-5 py-4 transition-[filter] hover:brightness-110"
      to={`/dashboard/teams/${encodeURIComponent(shift.teamId)}/oncall/${shift.groupId}`}
    >
      <span
        aria-hidden="true"
        className={`size-2.5 shrink-0 rounded-full ${onNow ? "bg-mint" : "bg-white/35"}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-white">
          {onNow ? "You're on call" : "Your next shift"} · {shift.groupName}
        </span>
        <span className="block truncate text-sm text-ink-muted">
          {shift.teamName} ·{" "}
          {onNow
            ? `until ${formatDateTime(shift.endsAt)}`
            : `${formatDateTime(shift.startsAt)} – ${formatDateTime(shift.endsAt)}`}
        </span>
      </span>
      <span
        aria-hidden="true"
        className="shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5"
      >
        →
      </span>
    </Link>
  );
}

function RecentActivity() {
  const { events, devices } = useDashboard();
  const recent: EventDto[] = (events ?? []).slice(0, 5);
  const since = phoneSince(devices);
  return (
    <section aria-labelledby="recent-heading" className="mt-9">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2 className="text-[17px] leading-6 font-medium text-white" id="recent-heading">
          Recent activity
        </h2>
        {recent.length > 0 ? (
          <Link className={`${textLink} text-sm`} to="/dashboard/notifications">
            View all <span aria-hidden="true">→</span>
          </Link>
        ) : null}
      </div>
      {events === null ? <p className="py-4 text-ink-faint">Loading activity…</p> : null}
      {events?.length === 0 ? (
        <EmptyState title="Nothing has been sent yet">
          Requests to your webhooks show up here.{" "}
          <Link className="hark-link" to="/dashboard/setup/webhook">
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
