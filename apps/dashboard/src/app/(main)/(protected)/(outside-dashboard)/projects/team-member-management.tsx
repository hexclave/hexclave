"use client";

import { DesignAlert, DesignListItemRow } from "@/components/design-components";
import { RemoveTeamMemberDialog, type RemovableTeamMember } from "@/components/remove-team-member-dialog";
import { Team } from "@hexclave/next";
import { useRef, useState } from "react";

export function TeamMemberManagement(props: {
  team: Pick<Team, "displayName" | "removeUser">,
  members: RemovableTeamMember[],
  currentUserId: string,
  canRemoveMembers: boolean,
  onRemoved: () => Promise<void>,
}) {
  const [selectedMember, setSelectedMember] = useState<RemovableTeamMember | null>(null);
  const [error, setError] = useState<string | null>(null);
  const memberListRef = useRef<HTMLDivElement>(null);

  return <section className="space-y-2" aria-label="Current team members">
    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Current members</h3>
    <p className="text-xs text-muted-foreground">Members can access every project owned by this team. Removing a member does not cancel purchased seats.</p>
    {error != null && <DesignAlert variant="error" title="Could not remove member" description={error} />}
    <div ref={memberListRef} tabIndex={-1} className="max-h-64 overflow-y-auto rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {props.members.map(member => <DesignListItemRow
        key={member.id}
        size="sm"
        title={member.teamProfile.displayName ?? member.id}
        subtitle={member.id === props.currentUserId ? "You" : member.id}
        // Removing yourself is "Leave team" (account settings), not this action.
        buttons={props.canRemoveMembers && member.id !== props.currentUserId ? [{
          id: "remove",
          label: "Remove",
          ariaLabel: `Remove ${member.teamProfile.displayName ?? member.id} from team`,
          onClick: () => {
            setError(null);
            setSelectedMember(member);
          },
        }] : []}
      />)}
    </div>
    {selectedMember != null && <RemoveTeamMemberDialog
      team={props.team}
      member={selectedMember}
      onClose={() => setSelectedMember(null)}
      onRemoved={props.onRemoved}
      onError={setError}
      memberListRef={memberListRef}
    />}
  </section>;
}
