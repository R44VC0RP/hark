import type { PendingTeamInviteDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../../lib/api";
import { useDashboard } from "../../lib/dashboard";
import { withArticle } from "../../lib/teams";
import { ErrorText, errorMessage, relativeFuture, TeamMark } from "../DashboardKit";
import { primaryButtonSmall } from "../ui";

/**
 * Invites addressed to the signed-in person's email, for teams they aren't
 * on yet. Someone who was invited and then signed in on the website, without
 * opening their link, finds the team waiting here and joins it in one step.
 * Renders nothing when there are none.
 */
export function PendingInvites({ className = "" }: { className?: string }) {
  const { refreshTeams, refreshOncall } = useDashboard();
  const navigate = useNavigate();
  const [invites, setInvites] = useState<PendingTeamInviteDto[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.listPendingInvites().then(
      (response) => {
        if (!cancelled) setInvites(response.invites);
      },
      () => {
        // Without the list there is nothing to offer; the invite link still works.
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (invites.length === 0) return null;

  const join = async (invite: PendingTeamInviteDto) => {
    setBusyId(invite.id);
    setError(null);
    try {
      const { team } = await api.acceptPendingInvite(invite.id);
      await refreshTeams();
      void refreshOncall();
      navigate(`/dashboard/teams/${encodeURIComponent(team.id)}`);
    } catch (err) {
      setError(errorMessage(err, `Could not join ${invite.teamName}`));
      setBusyId(null);
    }
  };

  return (
    <section aria-label="Invites waiting for you" className={className}>
      <ul className="space-y-3">
        {invites.map((invite) => (
          <li
            className="hark-glass flex flex-wrap items-center gap-x-4 gap-y-3 rounded-3xl p-4 sm:p-5"
            key={invite.id}
          >
            <TeamMark name={invite.teamName} />
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-[17px] leading-6 font-medium text-pretty text-white">
                {invite.invitedBy} invited you to {invite.teamName}
              </p>
              <p className="text-sm text-pretty text-ink-muted">
                You'd join as {withArticle(invite.role)}, with {invite.memberCount}{" "}
                {invite.memberCount === 1 ? "person" : "people"} already there. The invite expires{" "}
                {relativeFuture(invite.expiresAt)}.
              </p>
            </div>
            <button
              className={primaryButtonSmall}
              disabled={busyId !== null}
              onClick={() => void join(invite)}
              type="button"
            >
              {busyId === invite.id ? "Joining…" : `Join ${invite.teamName}`}
            </button>
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
    </section>
  );
}
