"use client";

import { DesignAlert, DesignBadge } from "@/components/design-components";
import { ActionDialog, Button } from "@/components/ui";
import { useReloadableRows } from "@/hooks/use-reloadable-rows";
import type { DataGridColumnDef } from "@hexclave/dashboard-ui-components";
import type { ServerUser } from "@hexclave/next";
import { fromNow } from "@hexclave/shared/dist/utils/dates";
import { captureError } from "@hexclave/shared/dist/utils/errors";
import { mapWithConcurrency } from "@hexclave/shared/dist/utils/promises";
import { Result } from "@hexclave/shared/dist/utils/results";
import { useCallback, useMemo, useState } from "react";
import { TableLoadError, UserPageTableSection } from "./user-page-table-section";

type UserSession = Awaited<ReturnType<ServerUser["getActiveSessions"]>>[number];

const revokeConcurrency = 10;

function getLocationLabel(session: UserSession) {
  const location = [session.geoInfo?.cityName, session.geoInfo?.countryCode].filter((part) => part != null && part !== "").join(", ");
  return location === "" ? "Unknown" : location;
}

export function UserSessionsSection({ user }: { user: Pick<ServerUser, "getActiveSessions" | "revokeSession" | "externalAuthProviders"> }) {
  const load = useCallback(async () => await user.getActiveSessions(), [user]);
  const { status, rows: sessions, reload } = useReloadableRows(load);
  const [sessionToRevoke, setSessionToRevoke] = useState<UserSession | null>(null);
  // A new object each time the dialog is opened. If it was dismissed and reopened while signing out, the first run finishing
  // must not close it or change its error, as sessions started since then weren't part of that run.
  const [revokeAllOpening, setRevokeAllOpening] = useState<object | null>(null);
  // How many sessions couldn't be signed out, by session ID, or by `revokeAllOpening` for signing out everywhere. Kept separately because
  // a request can finish after its dialog was dismissed and another opened, and must not affect the other one's error.
  const [failedCounts, setFailedCounts] = useState<ReadonlyMap<string | object, number>>(new Map());
  const setFailedCount = (target: string | object, count: number) => setFailedCounts((current) => new Map(current).set(target, count));

  const revoke = async (target: string | object, sessionsToRevoke: UserSession[]) => {
    setFailedCount(target, 0);
    // Failures are collected instead of thrown, so that one session that can't be revoked (for example because it just
    // ended) doesn't leave the others signed in, and the reload only starts once every request is done
    const results = await mapWithConcurrency(sessionsToRevoke, revokeConcurrency, async (session) => (
      await Result.fromThrowingAsync(async () => await user.revokeSession(session.id))
    ));
    await reload();
    const errors = results.flatMap((result) => result.status === "error" ? [result.error] : []);
    if (errors.length === 0) return;
    for (const error of errors) captureError("revoke-user-session", error);
    setFailedCount(target, errors.length);
    return "prevent-close" as const;
  };

  const renderRevokeError = (target: string | object) => {
    const count = failedCounts.get(target);
    if (count == null || count === 0) return null;
    return (
      <DesignAlert
        className="mt-3"
        variant="error"
        title={`Couldn't sign out ${count} ${count === 1 ? "session" : "sessions"}`}
        description="Please try again. If it keeps failing, reload the page to see which sessions are still active."
      />
    );
  };

  // The backend starts the session again when it receives a valid token from the external provider, so revoking it here
  // isn't enough to keep the user out
  const externalAuthNote = user.externalAuthProviders.length > 0
    && " This user has an external authentication provider, which can sign them back in automatically. To prevent that, also end their session with that provider.";

  const columns = useMemo<DataGridColumnDef<UserSession>[]>(() => [
    {
      id: "location",
      header: "Location",
      // Holds the IP address too, as with a column for each, the table would be wider than the page's content area on a
      // small laptop, with the sign-out button scrolled out of view
      width: 180,
      flex: 1,
      sortable: false,
      renderCell: ({ row }) => (
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-col py-1">
            <span className="truncate">{getLocationLabel(row)}</span>
            {row.geoInfo != null && <span className="truncate font-mono text-xs text-muted-foreground">{row.geoInfo.ip}</span>}
          </div>
          {row.isCurrentSession && <DesignBadge label="Your session" color="blue" size="sm" />}
        </div>
      ),
    },
    {
      id: "lastUsedAt",
      header: "Last used",
      width: 120,
      sortable: false,
      renderCell: ({ row }) => (
        <span className="text-sm text-muted-foreground" title={row.lastUsedAt?.toLocaleString()}>
          {row.lastUsedAt == null ? "Never" : fromNow(row.lastUsedAt)}
        </span>
      ),
    },
    {
      id: "createdAt",
      header: "Signed in",
      width: 120,
      sortable: false,
      renderCell: ({ row }) => (
        <span className="text-sm text-muted-foreground" title={row.createdAt.toLocaleString()}>{row.createdAt.toLocaleDateString()}</span>
      ),
    },
    {
      id: "actions",
      header: "",
      width: 110,
      minWidth: 110,
      maxWidth: 110,
      sortable: false,
      hideable: false,
      resizable: false,
      align: "right",
      // The backend refuses to revoke the session that the request itself is made with
      renderCell: ({ row }) => row.isCurrentSession ? null : (
        <Button variant="outline" size="sm" onClick={() => setSessionToRevoke(row)}>Sign out</Button>
      ),
    },
  ], []);

  return (
    <>
      <UserPageTableSection
        title="Active sessions"
        urlStateKey="usersessions"
        columns={columns}
        rows={sessions}
        getRowId={(session) => session.id}
        emptyLabel="No active sessions"
        isInitialLoading={status === "loading"}
        error={status === "error" ? <TableLoadError message="Couldn't load sessions." onRetry={reload} /> : null}
        paginated
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={!sessions.some((session) => !session.isCurrentSession)}
            onClick={() => setRevokeAllOpening({})}
          >
            Sign out everywhere
          </Button>
        }
      />
      <ActionDialog
        title="Sign out session"
        danger
        open={sessionToRevoke !== null}
        // Only closes the dialog this was rendered for, as a request can finish after its dialog was dismissed and another opened
        onOpenChange={(open) => {
          if (open || sessionToRevoke == null) return;
          setSessionToRevoke((current) => current === sessionToRevoke ? null : current);
          setFailedCount(sessionToRevoke.id, 0);
        }}
        okButton={{
          label: "Sign out",
          onClick: async () => {
            if (sessionToRevoke != null) return await revoke(sessionToRevoke.id, [sessionToRevoke]);
          },
        }}
        cancelButton
      >
        This ends the session. An access token it already holds may keep working for a few minutes until it expires. The user can sign in again.{externalAuthNote}
        {sessionToRevoke != null && renderRevokeError(sessionToRevoke.id)}
      </ActionDialog>
      <ActionDialog
        title="Sign out everywhere"
        danger
        open={revokeAllOpening !== null}
        onOpenChange={(open) => {
          if (open || revokeAllOpening == null) return;
          setRevokeAllOpening((current) => current === revokeAllOpening ? null : current);
          setFailedCount(revokeAllOpening, 0);
        }}
        okButton={{
          label: "Sign out everywhere",
          onClick: async () => {
            if (revokeAllOpening == null) return;
            // Fetched again so that sessions started since the table was loaded are included
            const latestSessions = await user.getActiveSessions();
            return await revoke(revokeAllOpening, latestSessions.filter((session) => !session.isCurrentSession));
          },
        }}
        cancelButton
      >
        This ends all of this user&apos;s sessions, except for impersonation sessions started by an admin. Access tokens they already hold may keep working for a few minutes until they expire. The user can sign in again.{externalAuthNote}
        {revokeAllOpening != null && renderRevokeError(revokeAllOpening)}
      </ActionDialog>
    </>
  );
}
