import type { AppDto } from "@hark/contracts";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Field, INPUT, relativeTime, Select } from "../../../components/DashboardKit";
import { CopyLine } from "../../../components/DashboardParts";
import { Listening, PhoneStrip } from "../../../components/dashboard/GetTheApp";
import {
  AskAgent,
  RecipeDone,
  RecipePage,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { secondaryButton } from "../../../components/ui";
import { useDashboard, usePoll } from "../../../lib/dashboard";
import { agentNames } from "./progress";

/** "status.example.com" -> "Status": a first guess at a name, until Hark can read the site's own. */
function nameFromUrl(value: string): string {
  try {
    const host = new URL(value).hostname.replace(/^www\./, "");
    const label = host.split(".")[0] ?? "";
    return label ? `${label.charAt(0).toUpperCase()}${label.slice(1)}` : "";
  } catch {
    return "";
  }
}

/**
 * `/dashboard/setup/app`: put a web app on the iPhone. Today an app is added
 * through an agent or harkctl, so step one hands over the exact words and
 * watches for the app to appear; step two waits for it to be opened.
 */
export function AppRecipe() {
  const data = useDashboard();
  const { apps, refreshApps } = data;
  const [params, setParams] = useSearchParams();
  const startNew = params.get("new") === "1";
  const own = [...(apps ?? [])]
    .filter((app) => !app.team)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const app = startNew
    ? null
    : (own.find((item) => item.id === params.get("app")) ?? own[0] ?? null);
  const opened = app ? (app.lastOpenedAt ?? app.consentedAt) : null;

  usePoll(refreshApps, apps !== null && (!app || !opened), 3000);

  return (
    <RecipePage
      description="Any web page becomes an app in Hark: it opens on your iPhone already signed in as you, with no login screen to build."
      title="Add an app"
    >
      <PhoneStrip quietWhenReady />
      {apps === null ? (
        <p className="text-ink-faint" role="status">
          Loading your apps…
        </p>
      ) : (
        <RecipeSteps
          steps={[
            {
              key: "add",
              title: "Add your app",
              done: Boolean(app),
              summary: "Paste its address. Hark hands your agent or your terminal the exact words.",
              result: app ? (
                <AddedResult
                  app={app}
                  onChoose={(id) => setParams({ app: id }, { replace: true })}
                  own={own}
                />
              ) : null,
              content: <AddApp connected={agentNames(data).length > 0} />,
            },
            {
              key: "open",
              title: "Open it on your iPhone",
              done: Boolean(opened),
              summary: "The first time, Hark asks whether to sign you in to it.",
              result: opened ? `Opened ${relativeTime(opened)}, signed in as you.` : null,
              content: app ? (
                <div>
                  <p className="text-[15px] text-ink">
                    Open Hark on your iPhone, go to Apps and tap{" "}
                    <span className="font-medium text-white">{app.name}</span>. Approve sign-in when
                    it asks.
                  </p>
                  <Listening className="mt-4">Waiting for you to open {app.name}…</Listening>
                </div>
              ) : null,
            },
          ]}
        />
      )}

      {app && opened ? (
        <RecipeDone title={`${app.name} is on your iPhone`}>
          <Link className={secondaryButton} to="/dashboard/apps">
            See your apps
          </Link>
          <Link className={secondaryButton} to="/dashboard/setup/app?new=1">
            Add another app
          </Link>
          <Link className={secondaryButton} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}

      <AskAgent
        note="No app yet? An agent with the Hark skill can build one and add it in one go."
        prompt="Make me a small web page that shows the status of my deploys and add it to Hark as an app, so it opens signed in on my iPhone."
      />
    </RecipePage>
  );
}

function AddApp({ connected }: { connected: boolean }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const trimmed = url.trim();
  const valid = /^https?:\/\/\S+\.\S+/.test(trimmed);
  const appName = name.trim() || nameFromUrl(trimmed) || "My app";

  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Field label="Address">
          <input
            autoComplete="off"
            className={INPUT}
            inputMode="url"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://status.example.com"
            type="url"
            value={url}
          />
        </Field>
        <Field label="Name">
          <input
            className={INPUT}
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
            placeholder={nameFromUrl(trimmed) || "Status"}
            value={name}
          />
        </Field>
      </div>
      {valid ? (
        <div className="mt-4 space-y-3">
          <div>
            <p className="mb-2 text-sm text-ink-muted">Say this to your agent:</p>
            <CopyLine
              label="prompt"
              value={`Add ${trimmed} to Hark as an app called "${appName}".`}
            />
          </div>
          <div>
            <p className="mb-2 text-sm text-ink-muted">Or run this:</p>
            <CopyLine
              label="command"
              value={`harkctl apps create --name "${appName}" --url ${trimmed}`}
            />
          </div>
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-ink-faint">
          Paste the address to get the words for your agent and the command for your terminal.
        </p>
      )}
      {connected ? null : (
        <p className="mt-3 text-sm text-warn">
          Adding an app needs a connected agent or harkctl.{" "}
          <Link className="underline underline-offset-2" to="/dashboard/setup/agent">
            Connect one first
          </Link>
          .
        </p>
      )}
      <Listening className="mt-4">Listening for the app to appear…</Listening>
    </div>
  );
}

function AddedResult({
  app,
  own,
  onChoose,
}: {
  app: AppDto;
  own: AppDto[];
  onChoose: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span>
        <span className="text-ink">{app.name}</span> was added {relativeTime(app.createdAt)}
        {app.createdBy ? ` by ${app.createdBy}` : ""}.
      </span>
      {own.length > 1 ? (
        <Select
          aria-label="App to set up"
          className="w-48"
          compact
          onChange={(event) => onChoose(event.target.value)}
          value={app.id}
        >
          {own.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
      ) : null}
    </div>
  );
}
