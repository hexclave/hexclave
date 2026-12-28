"use client";

import { ActionDialog, Button } from "@/components/ui";
import type { DataGridColumnDef } from "@hexclave/dashboard-ui-components";
import type { SentTeamInvitation, ServerTeam } from "@hexclave/next";
import { useMemo, useState } from "react";
import { UserPageTableSection } from "../../users/[userId]/user-page-table-section";

function getRecipientLabel(invitation: SentTeamInvitation) {
  return invitation.recipientEmail ?? "Unknown recipient";
}

export function TeamInvitationsSection({ team }: { team: Pick<ServerTeam, "displayName" | "useInvitations"> }) {
  const invitations = team.useInvitations();
  const [invitationToCancel, setInvitationToCancel] = useState<SentTeamInvitation | null>(null);

  const columns = useMemo<DataGridColumnDef<SentTeamInvitation>[]>(() => [
    {
      id: "recipient",
      header: "Email",
      width: 240,
      flex: 1,
      sortable: false,
      renderCell: ({ row }) => (
        <span className="truncate" title={getRecipientLabel(row)}>{getRecipientLabel(row)}</span>
      ),
    },
    {
      id: "expiresAt",
      header: "Expires",
      width: 200,
      sortable: false,
      renderCell: ({ row }) => (
        <span className="text-sm text-muted-foreground">{row.expiresAt.toLocaleString()}</span>
      ),
    },
    {
      id: "actions",
      header: "",
      width: 100,
      minWidth: 100,
      maxWidth: 100,
      sortable: false,
      hideable: false,
      resizable: false,
      align: "right",
      renderCell: ({ row }) => (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Cancel invitation for ${getRecipientLabel(row)}`}
          onClick={() => setInvitationToCancel(row)}
        >
          Cancel
        </Button>
      ),
    },
  ], []);

  return (
    <>
      <UserPageTableSection
        title="Pending invitations"
        urlStateKey="teaminvites"
        columns={columns}
        rows={invitations}
        getRowId={(invitation) => invitation.id}
        emptyLabel="No pending invitations"
        paginated
      />
      <ActionDialog
        title="Cancel invitation"
        danger
        open={invitationToCancel !== null}
        // Only closes the dialog this was rendered for, as a request can finish after its dialog was dismissed and another opened
        onOpenChange={(open) => { if (!open) setInvitationToCancel((current) => current === invitationToCancel ? null : current); }}
        okButton={{
          label: "Cancel invitation",
          onClick: async () => { await invitationToCancel?.revoke(); },
        }}
        cancelButton={{ label: "Keep invitation" }}
      >
        {invitationToCancel && `The invitation link sent to ${getRecipientLabel(invitationToCancel)} will stop working, and they won't be able to use it to join "${team.displayName}".`}
      </ActionDialog>
    </>
  );
}
