'use client';

import { useAdminApp } from '@/app/(main)/(protected)/projects/[projectId]/use-admin-app';
import { AvatarCell, AvatarCellSkeleton } from '@/components/ui';
import { Suspense } from 'react';
import { Link } from '../link';
import type { CustomerType } from './customer-selector';

/**
 * Table cell identifying a payments customer. Users and teams render as an
 * avatar + name linking to their detail page; custom customers have no
 * dashboard page or profile, so they render as their raw id.
 *
 * Shared by the transactions and invoices tables. Each cell loads its user/team
 * lazily under its own Suspense boundary so one slow lookup doesn't suspend
 * the whole grid.
 */
export function CustomerCell({ customerType, customerId }: { customerType: CustomerType, customerId: string }) {
  if (customerType === 'user') {
    return (
      <Suspense fallback={<AvatarCellSkeleton className="max-w-40" />}>
        <UserAvatarCell userId={customerId} />
      </Suspense>
    );
  }
  if (customerType === 'team') {
    return (
      <Suspense fallback={<AvatarCellSkeleton className="max-w-40" />}>
        <TeamAvatarCell teamId={customerId} />
      </Suspense>
    );
  }
  return (
    <span className="truncate" title={customerId}>
      Custom: <span className="font-mono text-xs">{customerId}</span>
    </span>
  );
}

/** For users and teams that no longer exist. Their payments still do, so show the id to keep rows distinguishable. */
function UnknownCustomerCell({ customerId }: { customerId: string }) {
  return (
    <div className="flex items-center gap-2 max-w-40" title={customerId}>
      <AvatarCell fallback='?' />
      <span className="truncate font-mono text-xs">{customerId}</span>
    </div>
  );
}

function UserAvatarCell({ userId }: { userId: string }) {
  const app = useAdminApp();
  const user = app.useUser(userId);

  if (!user) {
    return <UnknownCustomerCell customerId={userId} />;
  }
  return (
    <Link href={`/projects/${encodeURIComponent(app.projectId)}/users/${encodeURIComponent(userId)}`}>
      <div className="flex items-center gap-2 max-w-40 truncate">
        <AvatarCell
          src={user.profileImageUrl ?? undefined}
          fallback={user.displayName?.charAt(0) ?? user.primaryEmail?.charAt(0) ?? '?'}
        />
        {user.displayName ?? user.primaryEmail ?? userId}
      </div>
    </Link>
  );
}

function TeamAvatarCell({ teamId }: { teamId: string }) {
  const app = useAdminApp();
  const team = app.useTeam(teamId);
  if (!team) {
    return <UnknownCustomerCell customerId={teamId} />;
  }
  return (
    <Link href={`/projects/${encodeURIComponent(app.projectId)}/teams/${encodeURIComponent(teamId)}`}>
      <div className="flex items-center gap-2 max-w-40 truncate">
        <AvatarCell
          src={team.profileImageUrl ?? undefined}
          fallback={team.displayName.charAt(0)}
        />
        {team.displayName}
      </div>
    </Link>
  );
}
