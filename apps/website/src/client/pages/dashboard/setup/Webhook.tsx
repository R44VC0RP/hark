import type { EventDto, ServiceDto } from "@hark/contracts";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ErrorText, errorMessage, relativeTime, Select } from "../../../components/DashboardKit";
import { activityLabel, curlExample } from "../../../components/DashboardParts";
import { Listening, PhoneStrip } from "../../../components/dashboard/GetTheApp";
import {
  AskAgent,
  CopyButton,
  RecipeDone,
  RecipePage,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { api } from "../../../lib/api";
import { personalWebhooks, useDashboard, usePoll } from "../../../lib/dashboard";
import { Button, buttonStyles, CodeBlock, Field, FormError, Input } from "../../../ui";

/**
 * `/dashboard/setup/webhook`: a webhook, then its first request. With
 * `?new=1` it starts a fresh one; otherwise it picks up the newest webhook
 * (or `?service=<id>`) where that one stands.
 */
export function WebhookRecipe() {
  const { services, events, devices, refresh, refreshActivity } = useDashboard();
  const [params, setParams] = useSearchParams();
  const startNew = params.get("new") === "1";
  const requestedId = startNew ? null : params.get("service");
  // A team's source is not one of your webhooks, even though you made it.
  const list = personalWebhooks(services).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const matched = requestedId ? (list.find((item) => item.id === requestedId) ?? null) : null;
  const converted = requestedId
    ? ((services ?? []).find((item) => item.id === requestedId && item.oncallGroup) ?? null)
    : null;
  const missingRequested = Boolean(requestedId && services !== null && !matched);
  const service = startNew ? null : (matched ?? (requestedId ? null : (list[0] ?? null)));
  const received = service ? (events ?? []).filter((event) => event.serviceId === service.id) : [];
  const latest = received[0] ?? null;
  const hasReceived = received.length > 0 || Boolean(service?.lastReceived);
  const hasPhone = (devices ?? []).some((device) => device.active);

  // Watch for the request while the step is waiting for one.
  usePoll(refreshActivity, Boolean(service) && !hasReceived, 2500);

  return (
    <RecipePage
      description="A secret URL of your own. Anything that can make an HTTP request can send your iPhone a notification through it."
      title="Get notified from a webhook"
    >
      <PhoneStrip quietWhenReady />
      {missingRequested ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-edge bg-band px-4 py-3 text-small text-fg-muted sm:px-5"
          role="status"
        >
          <p className="min-w-0 flex-1 text-pretty">
            {converted?.oncallGroup ? (
              <>
                <span className="font-medium text-fg">{converted.title}</span> is now a source for{" "}
                {converted.oncallGroup.teamName}.{" "}
                <Link
                  className="link"
                  to={`/dashboard/teams/${encodeURIComponent(converted.oncallGroup.teamId)}/sources/${converted.id}`}
                >
                  Open the source
                </Link>
                .
              </>
            ) : (
              "That webhook wasn't found. It may have been deleted."
            )}
          </p>
          {list[0] ? (
            <Button
              onClick={() => {
                const firstWebhook = list[0];
                if (firstWebhook) setParams({ service: firstWebhook.id }, { replace: true });
              }}
              size="sm"
              variant="secondary"
            >
              Open newest webhook
            </Button>
          ) : null}
        </div>
      ) : null}
      {services === null ? (
        <p className="text-small text-fg-muted" role="status">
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
              done: hasReceived,
              summary: "POST to the URL. Sidetone shows the request here the moment it arrives.",
              result: latest ? (
                <ReceivedResult event={latest} hasPhone={hasPhone} />
              ) : service?.lastReceived ? (
                <>Sidetone received a request {relativeTime(service.lastReceived.at)}.</>
              ) : null,
              content: service ? <SendFirst key={service.id} service={service} /> : null,
            },
          ]}
        />
      )}

      {service && hasReceived ? (
        <RecipeDone
          title={
            hasPhone
              ? `${service.title} reaches your iPhone`
              : `${service.title} works. It needs your iPhone to deliver to`
          }
        >
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/notifications">
            See its deliveries
          </Link>
          <Link
            className={buttonStyles({ variant: "secondary" })}
            to="/dashboard/setup/webhook?new=1"
          >
            Add another webhook
          </Link>
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}

      <AskAgent
        prompt={`Create a Sidetone webhook service called "${service?.title ?? "Deploys"}" for me and send one test notification through it. Store its URL as a secret and tell me where you put it; don't print it.`}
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
    <form onSubmit={submit}>
      <div className="flex flex-wrap items-end gap-2.5">
        <Field className="min-w-0 flex-1 basis-56" htmlFor="webhook-name" label="Name">
          <Input
            id="webhook-name"
            maxLength={80}
            onChange={(event) => setTitle(event.target.value)}
            required
            value={title}
          />
        </Field>
        <Button disabled={title.trim().length === 0} loading={busy} type="submit" variant="primary">
          Create webhook
        </Button>
      </div>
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
        <span className="font-medium text-fg">{service.title}</span> was created{" "}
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
      <p className="text-small text-fg-muted">
        This webhook was made before Sidetone could show URLs again.{" "}
        <Link className="link" to="/dashboard/notifications">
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
        body: JSON.stringify({ body: "Your first Sidetone notification. It works." }),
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
      <CodeBlock code={curl} label="cURL" />
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <Button loading={state === "sending"} onClick={() => void send()} variant="primary">
          Send it from here
        </Button>
        <CopyButton label="Copy the command" value={curl} />
      </div>
      <FormError
        className="mt-3"
        message={
          state === "error" ? "That request didn't go through. Try the command above." : null
        }
      />
      <Listening className="mt-4">Listening for the first request to {service.title}…</Listening>
    </div>
  );
}

function ReceivedResult({ event, hasPhone }: { event: EventDto; hasPhone: boolean }) {
  const undelivered = event.status === "no_devices" || event.status === "failed";
  return (
    <span className={undelivered && !hasPhone ? "text-warning" : undefined}>
      Sidetone received “{event.body}” {relativeTime(event.createdAt)}.{" "}
      {event.status === "no_devices"
        ? hasPhone
          ? "No iPhone was signed in then, so it had nowhere to go. Send another and watch it arrive."
          : "No iPhone is signed in, so there was nowhere to deliver it."
        : `${activityLabel(event)}.`}
    </span>
  );
}
