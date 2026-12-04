import type { EventDto, ServiceDto } from "@hark/contracts";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CodeBlock } from "../../../components/CodeBlock";
import {
  ErrorText,
  errorMessage,
  Field,
  INPUT,
  relativeTime,
  Select,
} from "../../../components/DashboardKit";
import { activityLabel, curlExample } from "../../../components/DashboardParts";
import { Listening, PhoneStrip } from "../../../components/dashboard/GetTheApp";
import {
  AskAgent,
  CopyButton,
  RecipeDone,
  RecipePage,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { primaryButtonSmall, secondaryButton } from "../../../components/ui";
import { api } from "../../../lib/api";
import { personalWebhooks, useDashboard, usePoll } from "../../../lib/dashboard";

const CODE =
  "overflow-x-auto rounded-2xl bg-code p-4 font-mono text-[12.5px] leading-relaxed text-code-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]";

/**
 * `/dashboard/setup/webhook`: a webhook, then its first request. With
 * `?new=1` it starts a fresh one; otherwise it picks up the newest webhook
 * (or `?service=<id>`) where that one stands.
 */
export function WebhookRecipe() {
  const { services, events, devices, refresh, refreshActivity } = useDashboard();
  const [params, setParams] = useSearchParams();
  const startNew = params.get("new") === "1";
  // A team's source is not one of your webhooks, even though you made it.
  const list = personalWebhooks(services).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const service = startNew
    ? null
    : (list.find((item) => item.id === params.get("service")) ?? list[0] ?? null);
  const received = service ? (events ?? []).filter((event) => event.serviceId === service.id) : [];
  const first = received[received.length - 1] ?? null;
  const latest = received[0] ?? null;
  const hasPhone = (devices ?? []).some((device) => device.active);

  // Watch for the request while the step is waiting for one.
  usePoll(refreshActivity, Boolean(service) && received.length === 0, 2500);

  return (
    <RecipePage
      description="A secret URL of your own. Anything that can make an HTTP request can send your iPhone a notification through it."
      title="Get notified from a webhook"
    >
      <PhoneStrip quietWhenReady />
      {services === null ? (
        <p className="text-ink-faint" role="status">
          Loading your webhooks…
        </p>
      ) : (
        <RecipeSteps
          steps={[
            {
              key: "create",
              title: "Create a webhook",
              done: Boolean(service),
              summary: "Name it after what will call it. The name is who the notification is from.",
              result: service ? (
                <CreatedResult
                  list={list}
                  onChoose={(id) => setParams({ service: id }, { replace: true })}
                  service={service}
                />
              ) : null,
              content: (
                <CreateWebhook
                  count={list.length}
                  onCreated={async (created) => {
                    await refresh();
                    setParams({ service: created.id }, { replace: true });
                  }}
                />
              ),
            },
            {
              key: "send",
              title: "Send your first request",
              done: received.length > 0,
              summary: "POST to the URL. Hark shows the request here the moment it arrives.",
              result: latest ? <ReceivedResult event={latest} hasPhone={hasPhone} /> : null,
              content: service ? <SendFirst service={service} /> : null,
            },
          ]}
        />
      )}

      {service && first ? (
        <RecipeDone
          title={
            hasPhone
              ? `${service.title} reaches your iPhone`
              : `${service.title} works. It needs your iPhone to deliver to`
          }
        >
          <Link className={secondaryButton} to="/dashboard/notifications">
            See its deliveries
          </Link>
          <Link className={secondaryButton} to="/dashboard/setup/webhook?new=1">
            Add another webhook
          </Link>
          <Link className={secondaryButton} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}

      <AskAgent
        prompt={`Create a Hark webhook service called "${service?.title ?? "Deploys"}" for me and send one test notification through it. Store its URL as a secret and tell me where you put it; don't print it.`}
      />
    </RecipePage>
  );
}

function CreateWebhook({
  count,
  onCreated,
}: {
  count: number;
  onCreated: (service: ServiceDto) => Promise<void>;
}) {
  const [title, setTitle] = useState(count === 0 ? "My webhook" : `Webhook ${count + 1}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await api.createService({ title: title.trim(), imageUrl: null, url: null });
      await onCreated(response.service);
    } catch (err) {
      setError(errorMessage(err, "Could not create the webhook"));
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
      <div className="min-w-0 flex-1 basis-56">
        <Field label="Name">
          <input
            className={INPUT}
            maxLength={80}
            onChange={(event) => setTitle(event.target.value)}
            required
            value={title}
          />
        </Field>
      </div>
      <button
        className={`${primaryButtonSmall} mb-0.5 h-11`}
        disabled={busy || title.trim().length === 0}
        type="submit"
      >
        {busy ? "Creating…" : "Create webhook"}
      </button>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

function CreatedResult({
  service,
  list,
  onChoose,
}: {
  service: ServiceDto;
  list: ServiceDto[];
  onChoose: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span>
        <span className="text-ink">{service.title}</span> was created{" "}
        {relativeTime(service.createdAt)}.
      </span>
      {list.length > 1 ? (
        <Select
          aria-label="Webhook to set up"
          className="w-48"
          compact
          onChange={(event) => onChoose(event.target.value)}
          value={service.id}
        >
          {list.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </Select>
      ) : null}
    </div>
  );
}

function SendFirst({ service }: { service: ServiceDto }) {
  const { refreshActivity } = useDashboard();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const url = service.webhookUrl;

  if (!url) {
    return (
      <p className="text-sm text-ink-muted">
        This webhook was made before Hark could show URLs again.{" "}
        <Link className="hark-link" to="/dashboard/notifications">
          Rotate its token
        </Link>{" "}
        to get a new URL, then come back.
      </p>
    );
  }

  const send = async () => {
    setState("sending");
    try {
      const response = await fetch(new URL(url).pathname, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": `dashboard-test-${Date.now()}`,
        },
        body: JSON.stringify({ body: "Your first Hark notification. It works." }),
      });
      setState(response.ok ? "sent" : "error");
      void refreshActivity();
    } catch {
      setState("error");
    }
  };
  const curl = curlExample(url);

  return (
    <div>
      <CodeBlock className={CODE} code={curl} language="bash" />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          className={primaryButtonSmall}
          disabled={state === "sending"}
          onClick={() => void send()}
          type="button"
        >
          {state === "sending" ? "Sending…" : "Send it from here"}
        </button>
        <CopyButton label="Copy the command" value={curl} />
      </div>
      {state === "error" ? (
        <p className="mt-3 text-sm text-danger" role="alert">
          That request didn't go through. Try the command above.
        </p>
      ) : null}
      <Listening className="mt-4">Listening for the first request to {service.title}…</Listening>
    </div>
  );
}

function ReceivedResult({ event, hasPhone }: { event: EventDto; hasPhone: boolean }) {
  const undelivered = event.status === "no_devices" || event.status === "failed";
  return (
    <span className={undelivered && !hasPhone ? "text-warn" : undefined}>
      Hark received “{event.body}” {relativeTime(event.createdAt)}.{" "}
      {event.status === "no_devices"
        ? hasPhone
          ? "No iPhone was signed in then, so it had nowhere to go. Send another and watch it arrive."
          : "No iPhone is signed in, so there was nowhere to deliver it."
        : `${activityLabel(event)}.`}
    </span>
  );
}
