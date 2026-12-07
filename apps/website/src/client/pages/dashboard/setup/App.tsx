import { APP_NAME_MAX_CHARS, type AppDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  AppIcon,
  ErrorText,
  errorMessage,
  relativeTime,
  Select,
} from "../../../components/DashboardKit";
import { Listening, PhoneStrip } from "../../../components/dashboard/GetTheApp";
import {
  AskAgent,
  RecipeDone,
  RecipePage,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { ApiRequestError, api } from "../../../lib/api";
import { useDashboard, usePoll } from "../../../lib/dashboard";
import { Button, buttonStyles, Field, Input } from "../../../ui";

/** "status.example.com" -> "Status": the name to suggest when the site doesn't give one. */
function nameFromUrl(value: string): string {
  try {
    const host = new URL(value).hostname.replace(/^www\./, "");
    if (/^\d+(?:\.\d+){3}$/.test(host) || host.startsWith("[") || host.includes(":")) return "";
    const label = host.split(".")[0] ?? "";
    return label ? `${label.charAt(0).toUpperCase()}${label.slice(1)}` : "";
  } catch {
    return "";
  }
}

/** A new personal app sends its owner one notification; it is still on the lock screen for a while. */
function justAdded(app: AppDto): boolean {
  return Date.now() - new Date(app.createdAt).getTime() < 10 * 60 * 1000;
}

/**
 * `/dashboard/setup/app`: put a web app on the iPhone. Step one takes an
 * address and shows the name and icon Sidetone read from the site; step two
 * waits for the app to be opened on the iPhone.
 */
export function AppRecipe() {
  const data = useDashboard();
  const { apps, refreshApps } = data;
  const hasPhone = (data.devices ?? []).some((device) => device.active);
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
      description="Any web page becomes an app in Sidetone: it opens on your iPhone already signed in as you, with no login screen to build."
      title="Add an app"
    >
      <PhoneStrip quietWhenReady />
      {apps === null ? (
        <p className="text-small text-fg-muted" role="status">
          Loading your apps…
        </p>
      ) : (
        <RecipeSteps
          steps={[
            {
              key: "add",
              title: "Add your app",
              done: Boolean(app),
              summary: "Paste its address. Sidetone reads its name and icon from the site.",
              result: app ? (
                <AddedResult
                  app={app}
                  onChoose={(id) => setParams({ app: id }, { replace: true })}
                  own={own}
                />
              ) : null,
              content: (
                <AddApp
                  onAdded={(added) => {
                    void refreshApps();
                    setParams({ app: added.id }, { replace: true });
                  }}
                />
              ),
            },
            {
              key: "open",
              title: "Open it on your iPhone",
              done: Boolean(opened),
              summary: "The first time, Sidetone asks whether to sign you in to it.",
              result: opened ? `Opened ${relativeTime(opened)}, signed in as you.` : null,
              content: app ? (
                <div>
                  <p className="text-table text-pretty text-fg-muted">
                    {hasPhone && justAdded(app) ? (
                      <>
                        Your iPhone just got a notification:{" "}
                        <span className="font-medium text-fg">“{app.name} is ready”</span>. Tap it
                        to open the app in Sidetone, and approve sign-in when it asks.
                      </>
                    ) : (
                      <>
                        Open Sidetone on your iPhone, go to Apps and tap{" "}
                        <span className="font-medium text-fg">{app.name}</span>. Approve sign-in
                        when it asks.
                      </>
                    )}
                  </p>
                  {hasPhone && justAdded(app) ? (
                    <p className="mt-1.5 text-small text-fg-muted">
                      No notification? Open Sidetone, go to Apps and tap {app.name}.
                    </p>
                  ) : null}
                  <Listening className="mt-4">Waiting for you to open {app.name}…</Listening>
                </div>
              ) : null,
            },
          ]}
        />
      )}

      {app && opened ? (
        <RecipeDone title={`${app.name} is on your iPhone`}>
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/apps">
            See your apps
          </Link>
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/setup/app?new=1">
            Add another app
          </Link>
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}

      <AskAgent
        note="No app yet? An agent with the Sidetone skill can build one and add it in one go."
        prompt="Make me a small web page that shows the status of my deploys and add it to Sidetone as an app, so it opens signed in on my iPhone."
      />
    </RecipePage>
  );
}

/** An address Sidetone accepts for an app: https, or http on this computer. */
function isAppUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return (
      url.protocol === "http:" &&
      /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

type Lookup =
  | { state: "idle" }
  | { state: "looking"; url: string }
  | { state: "found"; url: string; name: string | null; iconUrl: string | null }
  | { state: "failed"; url: string; message: string };

/**
 * Step one. Paste an address and Sidetone reads the site's own name and icon
 * (`POST /api/apps/preview`); both can be changed before "Add" creates the
 * app (`POST /api/apps`), which also sends the iPhone a notification to open
 * it from.
 */
function AddApp({ onAdded }: { onAdded: (app: AppDto) => void }) {
  const [url, setUrl] = useState("");
  /** What the person typed over the site's own name and icon; `null` while they leave it be. */
  const [typedName, setTypedName] = useState<string | null>(null);
  const [typedIcon, setTypedIcon] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = url.trim();
  const valid = isAppUrl(trimmed);

  useEffect(() => {
    setLookup({ state: "idle" });
    if (!valid) return;
    let cancelled = false;
    // Wait for a pause in typing: every lookup makes Sidetone fetch the page.
    const timer = window.setTimeout(() => {
      setLookup({ state: "looking", url: trimmed });
      api.previewApp(trimmed).then(
        (preview) => {
          if (!cancelled) setLookup({ state: "found", url: trimmed, ...preview });
        },
        (err) => {
          if (cancelled) return;
          setLookup({
            state: "failed",
            url: trimmed,
            message:
              err instanceof ApiRequestError && err.status === 429
                ? "That's a lot of lookups in a minute. Name it yourself, or try again shortly."
                : "Sidetone couldn't read that page. You can still add it under your own name.",
          });
        },
      );
    }, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmed, valid]);

  // Never surface a previous URL's scraped metadata during the debounce window.
  const activeLookup: Lookup =
    lookup.state !== "idle" && lookup.url === trimmed ? lookup : { state: "idle" };
  const siteName = activeLookup.state === "found" ? activeLookup.name : null;
  const siteIcon = activeLookup.state === "found" ? activeLookup.iconUrl : null;
  const suggested = (siteName ?? nameFromUrl(trimmed)).slice(0, APP_NAME_MAX_CHARS);
  const appName = (typedName ?? suggested).trim().slice(0, APP_NAME_MAX_CHARS) || "My app";
  const icon = (typedIcon ?? siteIcon ?? "").trim();
  const iconUrl = /^https:\/\/\S+\.\S+/.test(icon) ? icon : null;
  const canSubmit =
    valid && !busy && activeLookup.state !== "looking" && activeLookup.state !== "idle";

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const { app } = await api.createApp({
        name: appName,
        url: trimmed,
        ...(iconUrl ? { iconUrl } : {}),
      });
      onAdded(app);
    } catch (err) {
      // The server's own words say which it was: already added, the account's limit, a bad address.
      setError(errorMessage(err, "Could not add the app"));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={add}>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Field htmlFor="app-address" label="Address">
          <Input
            autoComplete="off"
            id="app-address"
            inputMode="url"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://status.example.com"
            required
            type="url"
            value={url}
          />
        </Field>
        <Field htmlFor="app-name" label="Name">
          <Input
            id="app-name"
            maxLength={APP_NAME_MAX_CHARS}
            onChange={(event) => setTypedName(event.target.value)}
            placeholder="Status"
            value={typedName ?? suggested}
          />
        </Field>
      </div>

      {valid ? (
        <>
          <div className="sunk mt-4 flex items-center gap-3 rounded-control bg-pit p-3">
            <AppIcon app={{ name: appName, iconUrl }} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-body font-medium text-fg">{appName}</p>
              <p className="text-small text-pretty text-fg-muted" role="status">
                {activeLookup.state === "failed"
                  ? activeLookup.message
                  : activeLookup.state === "found"
                    ? siteName
                      ? siteIcon
                        ? "Sidetone read the name and icon from the site. Change either if you like."
                        : "Sidetone read the name from the site. It has no icon Sidetone can use."
                      : "The site doesn't name itself, so this name is from its address."
                    : "Reading the site's name and icon…"}
              </p>
            </div>
          </div>
          <div className="mt-3">
            <Field
              hint="A square image at an https address. Leave it empty to show the first letter."
              htmlFor="app-icon"
              label="Icon"
              optional
            >
              <Input
                autoComplete="off"
                id="app-icon"
                inputMode="url"
                onChange={(event) => setTypedIcon(event.target.value)}
                placeholder="https://status.example.com/icon.png"
                type="url"
                value={typedIcon ?? siteIcon ?? ""}
              />
            </Field>
          </div>
          <div className="mt-4">
            <Button
              className="max-w-full min-w-0"
              disabled={!canSubmit}
              loading={busy}
              type="submit"
              variant="primary"
            >
              <span className="min-w-0 truncate">Add {appName}</span>
            </Button>
          </div>
        </>
      ) : (
        <p className="mt-3 text-small text-fg-muted">
          {/^http:\/\//i.test(trimmed)
            ? "An app needs an https address, so it can be opened safely on your iPhone."
            : "Paste the address and Sidetone reads the app's name and icon from the site."}
        </p>
      )}
      <ErrorText>{error}</ErrorText>
    </form>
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
        <span className="font-medium text-fg">{app.name}</span> was added{" "}
        {relativeTime(app.createdAt)}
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
