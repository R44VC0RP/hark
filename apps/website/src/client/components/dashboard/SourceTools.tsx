import { useState } from "react";
import { CodeBlock, CopyField, Tabs } from "../../ui";
import { InlineCode } from "../DashboardKit";

/**
 * Where a source's address goes in each monitoring tool: three steps per
 * tool, checked against the vendor's own documentation on 2026-12-04 (the
 * `docs` links). One address accepts every tool; the steps only differ in
 * where to paste it.
 */

export type SourceToolId =
  | "grafana"
  | "alertmanager"
  | "datadog"
  | "sentry"
  | "cloudwatch"
  | "pagerduty"
  | "other";

/** What Sidetone calls each payload it recognises (`format` on a received request). */
export const FORMAT_NAMES: Record<string, string> = {
  hark: "Sidetone's own JSON",
  grafana: "Grafana",
  alertmanager: "Alertmanager",
  datadog: "Datadog",
  sentry: "Sentry",
  cloudwatch: "CloudWatch",
  pagerduty: "PagerDuty events",
  generic: "Plain text or other JSON",
};

interface StepContext {
  /** The source's address. */
  url: string;
  /** Datadog's custom payload, from the contracts package; `null` until it is loaded. */
  datadogPayload: string | null;
}

interface SourceTool {
  id: SourceToolId;
  name: string;
  /** The vendor page the steps were checked against; for "anything else", Sidetone's own docs. */
  docs: string;
  steps: (context: StepContext) => [React.ReactNode, React.ReactNode, React.ReactNode];
  /** One line under the steps: what happens when the alert recovers, or a caveat. */
  note: string;
}

const Address = ({ url }: { url: string }) => <CopyField className="mt-2" value={url} />;

export const SOURCE_TOOLS: SourceTool[] = [
  {
    id: "grafana",
    name: "Grafana",
    docs: "https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/",
    steps: ({ url }) => [
      <>
        In Grafana, go to <b>Alerts &amp; IRM</b> › <b>Alerting</b> ›{" "}
        <b>Notification configuration</b>, open the <b>Contact points</b> tab and choose{" "}
        <b>+ Add contact point</b>.
      </>,
      <>
        Pick the <b>Webhook</b> integration, paste this address into <b>URL</b> and choose{" "}
        <b>Save contact point</b>.
        <Address url={url} />
      </>,
      <>
        Select that contact point in an alert rule (under <b>Configure labels and notifications</b>)
        or in a notification policy.
      </>,
    ],
    note: "Test, in the contact point's form, sends Sidetone a test notification. When an alert recovers, the page resolves itself.",
  },
  {
    id: "alertmanager",
    name: "Alertmanager",
    docs: "https://prometheus.io/docs/alerting/latest/configuration/#webhook_config",
    steps: ({ url }) => [
      <>
        Add a receiver to <InlineCode>alertmanager.yml</InlineCode>:
        <CodeBlock
          className="mt-2"
          code={`receivers:\n  - name: hark\n    webhook_configs:\n      - url: ${url}`}
          label="alertmanager.yml"
        />
      </>,
      <>
        Send alerts to it: set <InlineCode>receiver: hark</InlineCode> on your route, or on a child
        route for the alerts that should page.
      </>,
      <>Reload Alertmanager so it reads the new configuration.</>,
    ],
    note: "send_resolved is on by default for webhooks, so when an alert recovers the page resolves itself.",
  },
  {
    id: "datadog",
    name: "Datadog",
    docs: "https://docs.datadoghq.com/integrations/webhooks/",
    steps: ({ url, datadogPayload }) => [
      <>
        In Datadog, open the <b>Webhooks</b> integration tile and add a webhook named{" "}
        <InlineCode>hark</InlineCode> with this address as its URL.
        <Address url={url} />
      </>,
      <>
        Leave <b>Payload</b> as it is, or paste this into it. Datadog's default works; this adds a
        link back to the monitor, its priority, and a key that keeps one page per monitor from
        trigger to recovery:
        {datadogPayload ? (
          <CodeBlock
            className="mt-2 [&_pre]:max-h-56"
            code={datadogPayload}
            label="Datadog payload"
          />
        ) : (
          <span className="mt-1 block text-small text-fg-muted">Loading the payload…</span>
        )}
      </>,
      <>
        Add <InlineCode>@webhook-hark</InlineCode> to the message of each monitor that should page.
      </>,
    ],
    note: "A monitor that recovers resolves its page. Warnings and no-data states arrive as low urgency.",
  },
  {
    id: "sentry",
    name: "Sentry",
    docs: "https://docs.sentry.io/organization/integrations/integration-platform/",
    steps: ({ url }) => [
      <>
        In Sentry, go to <b>Settings</b> › <b>Developer Settings</b> and create an internal
        integration.
      </>,
      <>
        Paste this address into <b>Webhook URL</b>, turn on <b>Alert Action</b> and save.
        <Address url={url} />
      </>,
      <>
        In an alert, add the action <b>Send a notification via</b> your integration.
      </>,
    ],
    note: "A metric alert that recovers resolves its page. An issue alert reports only when it fires, so resolve those pages in Sidetone, or also send the integration's issue webhooks and resolving the issue in Sentry does it.",
  },
  {
    id: "cloudwatch",
    name: "CloudWatch",
    docs: "https://docs.aws.amazon.com/sns/latest/dg/SendMessageToHttp.subscribe.html",
    steps: ({ url }) => [
      <>
        In the Amazon SNS console, pick or create a topic, then choose <b>Subscriptions</b> ›{" "}
        <b>Create subscription</b>. Set <b>Protocol</b> to <b>HTTPS</b> and paste this address into{" "}
        <b>Endpoint</b>.
        <Address url={url} />
      </>,
      <>
        Sidetone confirms the subscription by itself. Within a minute it stops showing{" "}
        <InlineCode>PendingConfirmation</InlineCode>.
      </>,
      <>
        In the CloudWatch alarm, under <b>Notification</b>, notify that topic when the alarm is{" "}
        <b>In alarm</b>, then choose <b>Add notification</b> and do the same for <b>OK</b>.
      </>,
    ],
    note: "The OK notification is what lets a recovered alarm resolve its page.",
  },
  {
    id: "pagerduty",
    name: "PagerDuty events",
    docs: "https://prometheus.io/docs/alerting/latest/configuration/#pagerduty_config",
    steps: ({ url }) => [
      <>
        Find where your tool sets the address of PagerDuty's Events API. In Alertmanager it is{" "}
        <InlineCode>url</InlineCode> under <InlineCode>pagerduty_configs</InlineCode>, or{" "}
        <InlineCode>pagerduty_url</InlineCode> under <InlineCode>global</InlineCode>.
      </>,
      <>
        Put this address there in place of <InlineCode>events.pagerduty.com</InlineCode>.
        <Address url={url} />
      </>,
      <>Keep the integration key the tool asks for, and trigger an alert.</>,
    ],
    note: "For any tool that already speaks PagerDuty's Events API, version 1 or 2. Trigger events open a page and resolve events close it. Acknowledge events are ignored: a person acknowledges a page in Sidetone.",
  },
  {
    id: "other",
    name: "Anything else",
    docs: "/docs#oncall-webhook",
    steps: ({ url }) => [
      <>
        POST to this address from your tool or script. JSON, a form or plain text all work.
        <Address url={url} />
      </>,
      <>
        For full control, send Sidetone's own JSON:
        <CodeBlock
          className="mt-2"
          code={`curl -X POST ${url} \\\n  -H 'Content-Type: application/json' \\\n  -d '{ "title": "Disk almost full", "body": "db-1 is at 92%", "dedupKey": "db-1-disk" }'`}
          label="cURL"
        />
      </>,
      <>
        When the problem is over, send <InlineCode>{'"action": "resolve"'}</InlineCode>, a{" "}
        <InlineCode>body</InlineCode>, and the same <InlineCode>dedupKey</InlineCode>:
        <CodeBlock
          className="mt-2"
          code={`curl -X POST ${url} \\\n  -H 'Content-Type: application/json' \\\n  -d '{ "body": "db-1 is back to normal", "action": "resolve", "dedupKey": "db-1-disk" }'`}
          label="Resolve cURL"
        />
        <span className="mt-2 block text-small text-fg-muted">
          Add <InlineCode>{'"urgency": "low"'}</InlineCode> for things that can wait.
        </span>
      </>,
    ],
    note: "Sidetone reads what it can from other payloads and tells you what it recognised.",
  },
];

/**
 * A tool picker and that tool's three steps. `tool` and `onTool` let the
 * surrounding screen remember the choice; without them it keeps its own.
 */
export function ToolSteps({
  url,
  datadogPayload,
  tool,
  onTool,
}: {
  url: string;
  /** Datadog's custom payload: `null` while it loads. Leave it out and Datadog isn't offered. */
  datadogPayload?: string | null;
  tool?: SourceToolId;
  onTool?: (tool: SourceToolId) => void;
}) {
  const [own, setOwn] = useState<SourceToolId>("grafana");
  const currentId = tool ?? own;
  const offered = SOURCE_TOOLS.filter(
    (item) => item.id !== "datadog" || datadogPayload !== undefined,
  );
  const current = offered.find((item) => item.id === currentId) ?? offered[0];
  if (!current) return null;
  const choose = (id: SourceToolId) => {
    setOwn(id);
    onTool?.(id);
  };
  const steps = current.steps({ url, datadogPayload: datadogPayload ?? null });

  return (
    <div>
      <p className="mb-1.5 text-small text-fg-muted">Where are the alerts coming from?</p>
      <Tabs
        items={offered.map((item) => ({ value: item.id, label: item.name }))}
        label="Where are the alerts coming from?"
        onChange={choose}
        value={current.id}
      />

      <ol aria-label={`Steps for ${current.name}`} className="mt-4 space-y-3.5">
        {steps.map((step, index) => (
          <li
            className="flex gap-3 text-table text-fg-muted [&_b]:font-medium [&_b]:text-fg"
            // biome-ignore lint/suspicious/noArrayIndexKey: three fixed steps per tool
            key={`${current.id}-${index}`}
          >
            <span
              aria-hidden="true"
              className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-inner border border-edge-strong bg-control text-micro font-medium text-fg-muted tabular-nums"
            >
              {index + 1}
            </span>
            <div className="min-w-0 flex-1 text-pretty">{step}</div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-small text-pretty text-fg-muted">
        {current.note}{" "}
        <a className="link" href={current.docs} rel="noopener noreferrer" target="_blank">
          {current.id === "other"
            ? "Sidetone's docs"
            : `${current.id === "pagerduty" ? "Alertmanager" : current.name}'s docs`}
        </a>
      </p>
    </div>
  );
}
