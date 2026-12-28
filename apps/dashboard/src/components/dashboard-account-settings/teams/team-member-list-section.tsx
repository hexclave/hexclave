'use client';

import { DesignAlert } from "@/components/design-components";
import { RemoveTeamMemberDialog, type RemovableTeamMember } from "@/components/remove-team-member-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Team, useUser } from "@hexclave/next";
import { Trash, User } from "@phosphor-icons/react";
import { useRef, useState } from "react";

export function TeamMemberListSection(props: { team: Team }) {
  const user = useUser({ or: 'redirect' });
  const readMemberPermission = user.usePermission(props.team, '$read_members');

  if (!readMemberPermission) {
    return null;
  }

  return <MemberListSectionInner team={props.team} />;
}

function MemberListSectionInner(props: { team: Team }) {
  const user = useUser({ or: 'redirect' });
  // Only team admins (team creators get `team_admin`, which contains
  // `$remove_members`) see the remove action; invited members only get
  // `$read_members`. The backend enforces the same permission.
  const canRemoveMembers = user.usePermission(props.team, '$remove_members') != null;
  const users = props.team.useUsers();
  const [selectedMember, setSelectedMember] = useState<RemovableTeamMember | null>(null);
  const [error, setError] = useState<string | null>(null);
  const memberListRef = useRef<HTMLDivElement>(null);
  const columnCount = canRemoveMembers ? 3 : 2;

  return (
    <div className="border border-black/[0.08] dark:border-white/[0.08] bg-white/80 dark:bg-background/80 backdrop-blur-xl rounded-2xl p-6 shadow-sm ring-1 ring-black/[0.04] dark:ring-0 flex flex-col gap-5">
      <div>
        <h3 className="font-semibold text-base text-foreground leading-snug">
          Team Members
        </h3>
        <p className="text-muted-foreground text-sm mt-1 leading-relaxed">
          The users who have access to this team.
        </p>
      </div>

      {error != null && <DesignAlert variant="error" title="Could not remove member" description={error} />}

      <div ref={memberListRef} tabIndex={-1} className="border border-black/[0.06] dark:border-white/[0.06] rounded-xl overflow-hidden shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Table>
          <TableHeader className="bg-zinc-50/50 dark:bg-zinc-900/50">
            <TableRow className="border-b border-black/[0.06] dark:border-white/[0.06]">
              <TableHead className="py-3 px-4 font-semibold text-xs text-muted-foreground uppercase tracking-wider w-[80px]">Avatar</TableHead>
              <TableHead className="py-3 px-4 font-semibold text-xs text-muted-foreground uppercase tracking-wider">Name</TableHead>
              {canRemoveMembers && <TableHead className="py-3 px-4 text-right w-[60px]"></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columnCount} className="text-center py-6 text-muted-foreground italic text-sm">
                  No members found
                </TableCell>
              </TableRow>
            ) : (
              users.map((member) => {
                const { id, teamProfile } = member;
                const initials = teamProfile.displayName?.slice(0, 2).toUpperCase() || '';
                return (
                  <TableRow key={id} className="border-b border-black/[0.04] dark:border-white/[0.04] last:border-b-0 hover:bg-zinc-50/30 dark:hover:bg-zinc-900/30 transition-colors duration-150">
                    <TableCell className="py-3 px-4">
                      <Avatar className="h-9 w-9 border border-black/[0.08] dark:border-white/[0.08] shadow-sm">
                        <AvatarImage src={teamProfile.profileImageUrl || undefined} />
                        <AvatarFallback className="bg-zinc-100 dark:bg-zinc-900 text-foreground font-semibold text-xs">
                          {initials || <User className="h-4 w-4 text-zinc-500" />}
                        </AvatarFallback>
                      </Avatar>
                    </TableCell>
                    <TableCell className="py-3 px-4 text-sm font-semibold text-foreground/90">
                      {teamProfile.displayName || (
                        <span className="text-muted-foreground italic font-normal text-xs">No display name set</span>
                      )}
                      {id === user.id && <span className="ml-2 text-xs font-normal text-muted-foreground">(you)</span>}
                    </TableCell>
                    {canRemoveMembers && (
                      <TableCell className="py-3 px-4 text-right">
                        {/* Removing yourself is "Leave team" further down this page. */}
                        {id !== user.id && (
                          <Button
                            onClick={() => {
                              setError(null);
                              setSelectedMember(member);
                            }}
                            size="icon"
                            variant="ghost"
                            aria-label={`Remove ${teamProfile.displayName ?? id} from team`}
                            title="Remove from team"
                            className="h-8 w-8 text-muted-foreground hover:text-red-500 hover:bg-zinc-100 dark:hover:bg-zinc-900 rounded-lg transition-colors hover:transition-none"
                          >
                            <Trash className="w-4 h-4" />
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {selectedMember != null && <RemoveTeamMemberDialog
        team={props.team}
        member={selectedMember}
        onClose={() => setSelectedMember(null)}
        // `team.removeUser` refreshes the team members cache, so `useUsers()` above
        // updates on its own; nothing else to reload here.
        onRemoved={async () => {}}
        onError={setError}
        memberListRef={memberListRef}
      />}
    </div>
  );
}
