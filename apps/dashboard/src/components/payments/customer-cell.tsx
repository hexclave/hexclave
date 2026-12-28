'use client';

import { useAdminApp } from '@/app/(main)/(protected)/projects/[projectId]/use-admin-app';
import { DesignButton } from '@/components/design-components';
import { AvatarCell, AvatarCellSkeleton } from '@/components/ui';
import { captureError } from '@hexclave/shared/dist/utils/errors';
import { ArrowClockwiseIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { ErrorBoundary } from 'next/dist/client/components/error-boundary';
import { Suspense, useCallback, useEffect, type ReactNode } from 'react';
import { Link } from '../link';
import type { CustomerType } from './customer-selector';

/**
 * Table cell identifying a payments customer. Users and teams render as an
 * avatar + name linking to their detail page; custom customers have no
 * dashboard page or profile, so they render as their raw id.
 *
 * Shared by the transactions and invoices tables. Each cell loads its user/team
 * lazily under its own Suspense and error boundaries so one slow or failed
 * lookup doesn't take down the whole grid.
 */
export function CustomerCell({ customerType, customerId }: { customerType: CustomerType, customerId: string }) {
  if (customerType === 'user') {
    return (
      <CustomerLookupBoundary key={customerId} customerType="user" customerId={customerId}>
        <UserAvatarCell userId={customerId} />
      </CustomerLookupBoundary>
    );
  }
  if (customerType === 'team') {
    return (
      <CustomerLookupBoundary key={customerId} customerType="team" customerId={customerId}>
        <TeamAvatarCell teamId={customerId} />
      </CustomerLookupBoundary>
    );
  }
  return (
    <span className="truncate" title={customerId}>
      Custom: <span className="font-mono text-xs">{customerId}</span>
    </span>
  );
}

type LookupCustomerType = Exclude<CustomerType, 'custom'>;

function CustomerLookupBoundary({ customerType, customerId, children }: { customerType: LookupCustomerType, customerId: string, children: ReactNode }) {
  // Memoized because a new component type on every render would remount the error state, and lose the retry button's loading state.
  const errorComponent = useCallback(({ error, reset }: { error: unknown, reset: () => void }) => (
    <FailedCustomerCell customerType={customerType} customerId={customerId} error={error} onLoaded={reset} />
  ), [customerType, customerId]);
  return (
    <ErrorBoundary errorComponent={errorComponent}>
      <Suspense fallback={<AvatarCellSkeleton className="max-w-40" />}>
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}

function FailedCustomerCell({ customerType, customerId, error, onLoaded }: {
  customerType: LookupCustomerType,
  customerId: string,
  error: unknown,
  onLoaded: () => void,
}) {
  const app = useAdminApp();
  useEffect(() => {
    captureError('payments-customer-cell-lookup', error);
  }, [error]);

  return (
    <div className="flex items-center gap-1.5 max-w-40" title={`Couldn't load this ${customerType}: ${customerId}`}>
      <WarningCircleIcon className="h-4 w-4 shrink-0 text-destructive" aria-label={`Couldn't load this ${customerType}`} />
      <span className="truncate font-mono text-xs">{customerId}</span>
      <DesignButton
        variant="ghost"
        size="icon"
        className="h-6 w-6 shrink-0"
        aria-label={`Retry loading ${customerType} ${customerId}`}
        onClick={async () => {
          // `useUser`/`useTeam` cache failed lookups, so re-rendering alone would throw the same error again. The `get`
          // equivalents always refetch and update that cache. If they fail too, the button reports it and we stay here.
          if (customerType === 'user') {
            await app.getUser(customerId);
          } else {
            await app.getTeam(customerId);
          }
          onLoaded();
        }}
      >
        <ArrowClockwiseIcon className="h-3.5 w-3.5" aria-hidden />
      </DesignButton>
    </div>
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
