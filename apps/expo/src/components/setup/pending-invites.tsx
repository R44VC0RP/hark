import type { PendingTeamInviteDto } from "@hark/contracts";
import { useRef, useState } from "react";
import { ApiError, api } from "../../lib/api";
import { haptic } from "../../lib/haptics";
import { Section } from "../../ui/list";
import { Text } from "../../ui/text";
import { StepRow } from "./step-row";

/**
 * Invites sent to the signed-in person's address, for someone who installed
 * Hark without opening the link (Set Up, right after sign-in) or is already
 * past Set Up (the Teams tab, `prominent` like its other headers). Join accepts
 * one by its ID (codes are stored hashed, so there is no link to open) and
 * the row goes away; `onChange` gets what is left and whether a team was
 * joined, so Set Up can ask what that team needs.
 */
export function PendingInvites({
  invites,
  email,
  onChange,
  prominent,
}: {
  invites: PendingTeamInviteDto[];
  email: string | null | undefined;
  onChange: (invites: PendingTeamInviteDto[], joined: boolean, removedError?: string) => void;
  prominent?: boolean;
}) {
  const [joining, setJoining] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const invitesRef = useRef(invites);
  invitesRef.current = invites;

  const join = async (invite: PendingTeamInviteDto) => {
    if (joining) return;
    setJoining(invite.id);
    setError(null);
    try {
      await api.acceptPendingInvite(invite.id);
      haptic.success();
      const rest = invitesRef.current.filter((item) => item.id !== invite.id);
      onChange(rest, true);
    } catch (cause) {
      haptic.error();
      if (cause instanceof ApiError && cause.status === 404) {
        const message = `The invite to ${invite.teamName} was used, revoked or has expired.`;
        setError(message);
        const rest = invitesRef.current.filter((item) => item.id !== invite.id);
        onChange(rest, false, message);
      } else {
        setError(cause instanceof Error ? cause.message : "Couldn’t join this team.");
      }
    } finally {
      setJoining(null);
    }
  };

  return (
    <Section
      footer={
        error ? (
          <Text accessibilityLiveRegion="polite" color="danger" variant="footnote">
            {error}
          </Text>
        ) : email ? (
          `Sent to ${email}.`
        ) : undefined
      }
      prominent={prominent}
      title="Invites"
    >
      {invites.map((invite) => (
        <StepRow
          action={{
            title: "Join",
            busy: joining === invite.id,
            busyTitle: "Joining…",
            disabled: joining !== null && joining !== invite.id,
            onPress: () => void join(invite),
          }}
          done={false}
          key={invite.id}
          subtitle={`${invite.invitedBy} invited you.`}
          symbol="person.2"
          title={invite.teamName}
        />
      ))}
    </Section>
  );
}
