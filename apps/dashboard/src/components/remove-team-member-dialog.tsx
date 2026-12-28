"use client";

import { ActionDialog } from "@/components/ui/action-dialog";
import { Team } from "@hexclave/next";
import { KnownError } from "@hexclave/shared/dist/known-errors";
import { captureError } from "@hexclave/shared/dist/utils/errors";
import { useRef, useState, type RefObject } from "react";

export type RemovableTeamMember = Awaited<ReturnType<Team["listUsers"]>>[number];

/**
 * Confirmation dialog for removing someone from a dashboard team (the teams that
 * own projects). Shared by the team dialog on the Projects page and the team
 * page in account settings so both explain the consequences and report
 * failures the same way.
 *
 * Callers are responsible for only offering this to users with
 * `$remove_members`; the backend enforces it regardless, and on the internal
 * project it also refuses to remove a team's last member or last member who can
 * manage members (those come back as known errors with readable messages).
 *
 * Errors are reported through `onError` rather than shown in the dialog because
 * the dialog closes once the OK handler settles, so the message has to live in
 * the caller's (persistent) UI.
 */
export function RemoveTeamMemberDialog(props: {
  team: Pick<Team, "displayName" | "removeUser">,
  member: RemovableTeamMember,
  onClose: () => void,
  onRemoved: () => Promise<void>,
  onError: (message: string) => void,
  /** Focused after a removal, when the button that opened this dialog is gone. Needs a `tabIndex`. */
  memberListRef: RefObject<HTMLElement | null>,
}) {
  // Callers render this dialog on click instead of giving it a trigger, so it has to return keyboard focus on its own.
  const [opener] = useState(() => document.activeElement);
  const removedRef = useRef(false);
  // Cancel stays enabled while a removal is pending, and `ActionDialog` closes itself again once the removal settles. By
  // then the caller may have opened this dialog for another member, so only report the first close or we'd dismiss that one.
  const closedRef = useRef(false);
  const memberName = props.member.teamProfile.displayName ?? props.member.id;
  return <ActionDialog
    open
    onOpenChange={open => {
      if (open || closedRef.current) return;
      closedRef.current = true;
      props.onClose();
    }}
    title="Remove team member?"
    description={`Remove ${memberName} from ${props.team.displayName}? They will lose this team's access to all projects it owns. This does not delete their account or the projects.`}
    danger
    cancelButton
    onCloseAutoFocus={event => {
      event.preventDefault();
      if (!removedRef.current && opener instanceof HTMLElement) {
        opener.focus();
      } else {
        props.memberListRef.current?.focus();
      }
    }}
    okButton={{
      label: "Remove member",
      onClick: async () => {
        try {
          await props.team.removeUser(props.member.id);
        } catch (cause) {
          captureError("dashboard-team-member-removal", cause);
          // Known errors (eg. "last member") carry messages meant for users; anything
          // else may contain internal details, so only a generic message is shown.
          const reason = KnownError.isKnownError(cause) ? cause.humanReadableMessage : "Something went wrong. Please try again.";
          // Name the member: this can arrive after the dialog was dismissed and reopened for someone else.
          props.onError(`${memberName}: ${reason}`);
          return;
        }
        removedRef.current = true;
        await props.onRemoved();
      },
    }}
  />;
}
