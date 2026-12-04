import type { OncallGroupDto } from "@hark/contracts";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CodeBlock } from "../../components/CodeBlock";
import {
  EmptyState,
  InlineCode,
  LIST_PANEL,
  PageHeader,
  relativeTime,
  SectionTitle,
  Select,
} from "../../components/DashboardKit";
import { CopyLine } from "../../components/DashboardParts";
import { ToolSteps } from "../../components/dashboard/SourceTools";
import { primaryButtonSmall } from "../../components/ui";
import { useDashboard } from "../../lib/dashboard";
import { useTeam } from "../../lib/teams";

const PANEL = "hark-glass rounded-3xl p-4 sm:p-5";
const CODE =
  "overflow-x-auto rounded-2xl bg-code p-4 font-mono text-[12.5px] leading-relaxed text-code-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]";

/**
 * `/dashboard/teams/:teamId/sources`: where pages come from. Until teams own
 * their sources, this shows every way to page a group today (a webhook, the
 * CLI, an agent, the API) with snippets that already carry the group's ID,
 * and the sources seen in the team's recent pages.
 */
export function TeamSources() {
  const team = useTeam();
  const [params, setParams] = useSearchParams();
  const groups = team.groups;
  const selected = groups?.find((group) => group.id === params.get("group")) ?? groups?.[0] ?? null;

  return (
    <div>
      <PageHeader
        description="Where pages come from: a monitoring tool, a script or an agent. A source pages a group, and Hark rings whoever is on call there."
        title="Sources"
      />

      {groups === null ? <p className="py-3 text-ink-faint">Loading…</p> : null}

      {groups?.length === 0 ? (
        <EmptyState title="A source needs someone to page">
          {team.manage ? (
            <>
              <Link className="hark-link" to={`${team.base}/oncall?new=1`}>
                Set up a rotation
              </Link>{" "}
              first. Then come back here to point your tools at it.
            </>
          ) : (
            "A team admin sets up the rotation first. Then sources can page it."
          )}
        </EmptyState>
      ) : null}

      {selected && groups ? (
        <>
          <SeenSources />

          <section aria-labelledby="tools-title" className="mt-9">
            <SectionTitle
              hint="One address takes alerts from any tool. Pick yours for the three steps."
              id="tools-title"
              title="Where the address goes"
            />
            <div className={PANEL}>
              <ToolSteps url={`${window.location.origin}/hooks/<source address>`} />
            </div>
          </section>

          <section aria-labelledby="connect-title" className="mt-9">
            <SectionTitle
              action={
                groups.length > 1 ? (
                  <div className="flex items-center gap-2 text-sm text-ink-muted">
                    <span aria-hidden="true">Page</span>
                    <Select
                      aria-label="Group to page"
                      className="w-52"
                      compact
                      onChange={(event) =>
                        setParams({ group: event.target.value }, { replace: true })
                      }
                      value={selected.id}
                    >
                      {groups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                ) : null
              }
              hint={`Every snippet below pages ${selected.name}.`}
              id="connect-title"
              title="Connect a source"
            />
            <div className="grid gap-4 xl:grid-cols-2">
              <WebhookSource group={selected} />
              <CliSource group={selected} />
              <AgentSource group={selected} />
              <ApiSource group={selected} />
            </div>
            <p className="mt-4 max-w-[46rem] text-sm text-pretty text-ink-faint">
              Send the same <InlineCode>dedup key</InlineCode> while a problem lasts and repeats
              merge into the open page instead of paging again. Add{" "}
              <InlineCode>"urgency": "low"</InlineCode> for things that can wait: one quiet alert,
              no ringing, nobody else paged.
            </p>
          </section>
        </>
      ) : null}
    </div>
  );
}

/** Sources seen in the team's newest pages: a stand-in for a real list of sources. */
function SeenSources() {
  const team = useTeam();
  const pages = team.recentPages;
  if (!pages) return null;
  const memberNames = new Set(team.members.map((member) => member.name));
  const seen = new Map<string, { last: string; count: number; group: string; person: boolean }>();
  for (const page of pages) {
    const entry = seen.get(page.source);
    if (entry) entry.count += 1;
    else {
      seen.set(page.source, {
        last: page.createdAt,
        count: 1,
        group: page.groupName,
        person: memberNames.has(page.source),
      });
    }
  }
  const sources = [...seen.entries()].sort((a, b) => b[1].last.localeCompare(a[1].last));

  return (
    <section aria-labelledby="seen-title">
      <SectionTitle
        hint={`From this team's last ${pages.length} ${pages.length === 1 ? "page" : "pages"}.`}
        id="seen-title"
        title="Paging this team"
      />
      {sources.length === 0 ? (
        <EmptyState title="Nothing has paged this team yet">
          Connect a source below, then send a page to see it here.
        </EmptyState>
      ) : (
        <ul className={LIST_PANEL}>
          {sources.map(([name, info]) => (
            <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3" key={name}>
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-sm font-medium text-white">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate font-medium text-white">{name}</p>
                <p className="truncate text-[13px] text-ink-faint">
                  {info.person ? "Sent by hand" : "Source"} · {info.count}{" "}
                  {info.count === 1 ? "page" : "pages"} · last to {info.group}
                </p>
              </div>
              <p className="shrink-0 text-[13px] text-ink-muted tabular-nums">
                last page {relativeTime(info.last)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SourceCard({
  title,
  summary,
  children,
}: {
  title: string;
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <article className={`${PANEL} flex min-w-0 flex-col`}>
      <h3 className="text-[17px] font-medium text-white">{title}</h3>
      <p className="mt-1 mb-4 text-sm text-pretty text-ink-muted">{summary}</p>
      <div className="mt-auto min-w-0">{children}</div>
    </article>
  );
}

function WebhookSource({ group }: { group: OncallGroupDto }) {
  const { services, createService } = useDashboard();
  const usable = (services ?? []).filter((service) => service.webhookUrl);
  const [serviceId, setServiceId] = useState("");
  const service = usable.find((item) => item.id === serviceId) ?? usable[0] ?? null;
  const url = service?.webhookUrl ?? `${window.location.origin}/hooks/<your webhook>`;
  const code = [
    `curl -X POST ${url} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H 'Idempotency-Key: api-5xx' \\`,
    `  -d '{ "title": "API error rate above 20%", "body": "5xx on POST /v1/charges", "oncall": "${group.id}" }'`,
  ].join("\n");
  return (
    <SourceCard
      summary={
        <>
          For Grafana, Sentry, a cron job, CI: anything that can POST. Add{" "}
          <InlineCode>"oncall"</InlineCode> to one of your webhooks and it pages the group instead
          of notifying only you.
        </>
      }
      title="A monitoring tool or a script"
    >
      {services === null ? <p className="text-sm text-ink-faint">Loading your webhooks…</p> : null}
      {services !== null && usable.length === 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <button className={primaryButtonSmall} onClick={createService} type="button">
            Create a webhook
          </button>
          <span className="text-[13px] text-ink-faint">
            {(services?.length ?? 0) > 0
              ? "Or rotate one of yours under Personal › Notifications to show its URL here."
              : "It gets a secret URL to POST to."}
          </span>
        </div>
      ) : null}
      {usable.length > 1 ? (
        <div className="mb-3 flex items-center gap-2 text-sm text-ink-muted">
          <span aria-hidden="true">Webhook</span>
          <Select
            aria-label="Webhook to use"
            className="w-48"
            compact
            onChange={(event) => setServiceId(event.target.value)}
            value={service?.id ?? ""}
          >
            {usable.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      <CodeBlock className={CODE} code={code} language="bash" />
      <p className="mt-2 text-[13px] text-ink-faint">
        {service
          ? `Pages show "${service.title}" as their source. This webhook is yours, not the team's: it stops if you leave.`
          : "Webhooks live under Personal › Notifications."}
      </p>
    </SourceCard>
  );
}

function CliSource({ group }: { group: OncallGroupDto }) {
  return (
    <SourceCard
      summary={
        <>
          From a terminal, a deploy script or a runbook. Install <InlineCode>harkctl</InlineCode>{" "}
          and sign in once.
        </>
      }
      title="The command line"
    >
      <div className="space-y-2">
        <CopyLine label="install command" value="npm install -g harkctl && harkctl auth login" />
        <CopyLine
          label="page command"
          value={`harkctl page ${group.id} "API error rate above 20%" --dedup-key api-5xx`}
        />
      </div>
    </SourceCard>
  );
}

function AgentSource({ group }: { group: OncallGroupDto }) {
  return (
    <SourceCard
      summary="Claude Code, OpenCode, Cursor or any agent with the Hark MCP server can raise and resolve pages. Only people can acknowledge."
      title="An agent"
    >
      <div className="space-y-2">
        <CopyLine label="MCP server URL" value={`${window.location.origin}/mcp`} />
        <CopyLine
          label="prompt"
          value={`If the deploy fails, page the on-call group ${group.id} with Hark. Use a short title and a dedup key.`}
        />
      </div>
    </SourceCard>
  );
}

function ApiSource({ group }: { group: OncallGroupDto }) {
  const code = [
    `curl -X POST ${window.location.origin}/api/agent/oncall/${group.id}/pages \\`,
    `  -H "Authorization: Bearer $HARK_TOKEN" \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -d '{ "title": "API error rate above 20%", "dedupKey": "api-5xx" }'`,
  ].join("\n");
  return (
    <SourceCard
      summary={
        <>
          For your own code. Use an agent token with the <InlineCode>oncall:write</InlineCode>{" "}
          scope.
        </>
      }
      title="The API"
    >
      <CodeBlock className={CODE} code={code} language="bash" />
    </SourceCard>
  );
}
