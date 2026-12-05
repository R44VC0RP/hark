import type { PendingTeamInviteDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../../lib/api";
import { useDashboard } from "../../lib/dashboard";
import { withArticle } from "../../lib/teams";
import { Button } from "../../ui";
import { ErrorText, errorMessage, relativeFuture, TeamMark } from "../DashboardKit";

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
      <ul className="divide-y divide-edge rounded-card border border-edge bg-band">
        {invites.map((invite) => (
          <li
            className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5 sm:px-5"
            key={invite.id}
          >
            <TeamMark name={invite.teamName} />
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-body font-medium text-pretty text-fg">
                {invite.invitedBy} invited you to {invite.teamName}
              </p>
              <p className="text-small text-pretty text-fg-muted tabular-nums">
                You'd join as {withArticle(invite.role)}, with {invite.memberCount}{" "}
                {invite.memberCount === 1 ? "person" : "people"} already there. The invite expires{" "}
                {relativeFuture(invite.expiresAt)}.
              </p>
            </div>
            <Button
              disabled={busyId !== null}
              loading={busyId === invite.id}
              onClick={() => void join(invite)}
              variant="primary"
            >
              Join {invite.teamName}
            </Button>
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
    </section>
  );
}
