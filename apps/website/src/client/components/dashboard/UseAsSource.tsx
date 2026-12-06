import type { OncallGroupDto, ServiceDto, TeamDto } from "@hark/contracts";
import { useEffect, useId, useState } from "react";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/format";
import { Button, Dialog, DialogFooter, Field, FormError, Select } from "../../ui";

interface Choice {
  team: TeamDto;
  group: OncallGroupDto;
}

/**
 * Turns a personal webhook into a team's source: its address stays the same,
 * and what arrives there pages whoever is on call in the chosen group
 * instead of notifying only its owner. Undone from the source's own screen.
 */
export function UseAsSourceModal({
  service,
  teams,
  onClose,
  onSaved,
}: {
  service: ServiceDto;
  /** The viewer's teams; only those with an on-call group are offered. */
  teams: TeamDto[];
  onClose: () => void;
  onSaved: (teamId: string) => void;
}) {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [groupId, setGroupId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const pagesId = useId();

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryKey retriggers group lookup on retry
  useEffect(() => {
    let cancelled = false;
    const eligible = teams.filter((team) => team.oncallGroupCount > 0);
    setLoadError(null);
    void Promise.allSettled(
      eligible.map((team) =>
        api
          .listOncallGroups(team.id)
          .then((response) => response.groups.map((group) => ({ team, group }))),
      ),
    ).then((results) => {
      if (cancelled) return;
      const loaded: Choice[] = [];
      let failed = 0;
      let firstFailure: unknown = null;
      for (const outcome of results) {
        if (outcome.status === "fulfilled") {
          loaded.push(...outcome.value);
        } else {
          failed += 1;
          if (firstFailure === null) firstFailure = outcome.reason;
        }
      }
      setChoices(loaded.length === 0 && failed > 0 ? null : loaded);
      setGroupId((current) => current || (loaded[0]?.group.id ?? ""));
      if (failed > 0) {
        setLoadError(
          failed === eligible.length
            ? errorMessage(firstFailure, "Could not load your teams' on-call groups")
            : "Could not load on-call groups for some teams.",
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [teams, retryKey]);

  const chosen = choices?.find((choice) => choice.group.id === groupId) ?? null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      await api.updateService(service.id, { oncallGroupId: chosen.group.id });
      onSaved(chosen.team.id);
    } catch (err) {
      setError(errorMessage(err, "Could not make this a source"));
      setBusy(false);
    }
  };

  return (
    <Dialog
      busy={busy}
      description="Its address stays the same. What arrives there pages whoever is on call, instead of notifying only you."
      onClose={onClose}
      open
      title={`Use ${service.title} as a source`}
    >
      <form onSubmit={submit}>
        {choices === null && loadError ? (
          <p className="text-small text-fg-muted">
            Couldn't load on-call groups.{" "}
            <button
              className="link"
              onClick={() => setRetryKey((value) => value + 1)}
              type="button"
            >
              Try again
            </button>
          </p>
        ) : choices?.length === 0 && !loadError ? (
          <p className="text-body text-fg-muted">
            None of your teams has an on-call group yet. Start a rotation first.
          </p>
        ) : (
          <Field
            hint={
              chosen?.group.current
                ? `${chosen.group.current.person.name} is on call there now. To undo this later, open the source and choose "Stop paging the team".`
                : 'To undo this later, open the source and choose "Stop paging the team".'
            }
            htmlFor={pagesId}
            label="Pages"
          >
            <Select
              className="w-full"
              disabled={choices === null}
              id={pagesId}
              onChange={(event) => setGroupId(event.target.value)}
              value={groupId}
            >
              {choices === null ? <option value="">Loading your teams' groups…</option> : null}
              {choices?.map(({ team, group }) => (
                <option key={group.id} value={group.id}>
                  {team.name}: {group.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <FormError className="mt-3" message={error ?? loadError} />
        <DialogFooter className="mt-6">
          <Button disabled={busy} onClick={onClose} variant="secondary">
            Cancel
          </Button>
          <Button disabled={!chosen} loading={busy} type="submit" variant="primary">
            Use as a source
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
