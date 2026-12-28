"use client";

import { useAdminApp } from "@/app/(main)/(protected)/projects/[projectId]/use-admin-app";
import { TableLoadError, UserPageTableSection } from "@/app/(main)/(protected)/projects/[projectId]/users/[userId]/user-page-table-section";
import { DesignAlert, DesignBadge } from "@/components/design-components";
import { StyledLink } from "@/components/link";
import { ActionDialog, Button } from "@/components/ui";
import { useReloadableRows } from "@/hooks/use-reloadable-rows";
import type { DataGridColumnDef } from "@hexclave/dashboard-ui-components";
import type { ServerTeam, ServerUser } from "@hexclave/next";
import { mapWithConcurrency } from "@hexclave/shared/dist/utils/promises";
import { listAllTeams, teamsPageSize, type TeamPageLister } from "@hexclave/shared/dist/utils/team-lists";
import { urlString } from "@hexclave/shared/dist/utils/urls";
import { useCallback, useMemo, useState } from "react";

type ListedApiKey =
  | Awaited<ReturnType<ServerUser["listApiKeys"]>>[number]
  | Awaited<ReturnType<ServerTeam["listApiKeys"]>>[number];

type ApiKeyRow = {
  apiKey: ListedApiKey,
  /** The team a user's key is limited to, or null if the key isn't tied to a team membership. */
  memberTeamName: string | null,
};

// A user can be in thousands of teams, and each one takes a request
const memberKeysConcurrency = 10;

function getMaskedValue(apiKey: ListedApiKey) {
  return `••••${apiKey.value.lastFour}`;
}

function ApiKeyStatusBadge({ apiKey }: { apiKey: ListedApiKey }) {
  switch (apiKey.whyInvalid()) {
    case null: {
      return <DesignBadge label="Active" color="green" size="sm" />;
    }
    case "manually-revoked": {
      return <DesignBadge label="Revoked" color="red" size="sm" />;
    }
    case "expired": {
      return <DesignBadge label="Expired" color="orange" size="sm" />;
    }
  }
}

function ApiKeysTable(props: { load: () => Promise<ApiKeyRow[]>, urlStateKey: string }) {
  const { status, rows, reload } = useReloadableRows(props.load);
  const [keyToRevoke, setKeyToRevoke] = useState<ListedApiKey | null>(null);

  const columns = useMemo<DataGridColumnDef<ApiKeyRow>[]>(() => [
    {
      id: "description",
      header: "Key",
      // Holds several values instead of giving each a column, as the table would otherwise be wider than the user page's
      // content area on a small laptop, with the revoke button scrolled out of view
      width: 200,
      flex: 1,
      sortable: false,
      renderCell: ({ row }) => (
        <div className="flex min-w-0 flex-col py-1">
          <span className="truncate" title={row.apiKey.description}>{row.apiKey.description}</span>
          <span className="truncate text-xs text-muted-foreground">
            <span className="font-mono">{getMaskedValue(row.apiKey)}</span>
            {row.memberTeamName != null && ` · Only for ${row.memberTeamName}`}
          </span>
        </div>
      ),
    },
    {
      id: "createdAt",
      header: "Created",
      width: 100,
      sortable: false,
      renderCell: ({ row }) => <span className="text-sm text-muted-foreground">{row.apiKey.createdAt.toLocaleDateString()}</span>,
    },
    {
      id: "expiresAt",
      header: "Expires",
      width: 100,
      sortable: false,
      renderCell: ({ row }) => <span className="text-sm text-muted-foreground">{row.apiKey.expiresAt?.toLocaleDateString() ?? "Never"}</span>,
    },
    {
      id: "status",
      header: "Status",
      width: 90,
      sortable: false,
      renderCell: ({ row }) => <ApiKeyStatusBadge apiKey={row.apiKey} />,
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
      renderCell: ({ row }) => row.apiKey.isValid() ? (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Revoke ${row.apiKey.description}`}
          onClick={() => setKeyToRevoke(row.apiKey)}
        >
          Revoke
        </Button>
      ) : null,
    },
  ], []);

  return (
    <>
      <UserPageTableSection
        title="API keys"
        urlStateKey={props.urlStateKey}
        columns={columns}
        rows={rows}
        getRowId={(row) => row.apiKey.id}
        emptyLabel="No API keys"
        isInitialLoading={status === "loading"}
        error={status === "error" ? <TableLoadError message="Couldn't load API keys." onRetry={reload} /> : null}
        paginated
      />
      <ActionDialog
        title="Revoke API key"
        danger
        open={keyToRevoke !== null}
        // Only closes the dialog this was rendered for, as a request can finish after its dialog was dismissed and another opened
        onOpenChange={(open) => { if (!open) setKeyToRevoke((current) => current === keyToRevoke ? null : current); }}
        okButton={{
          label: "Revoke key",
          onClick: async () => {
            await keyToRevoke?.revoke();
            await reload();
          },
        }}
        cancelButton
      >
        {keyToRevoke && `"${keyToRevoke.description}" (${getMaskedValue(keyToRevoke)}) will stop working immediately. This can't be undone.`}
      </ActionDialog>
    </>
  );
}

function ApiKeysTurnedOffAlert({ type }: { type: "User" | "Team" }) {
  const adminApp = useAdminApp();
  return (
    <DesignAlert
      variant="info"
      title={`${type} API keys are turned off`}
      description={<>
        Existing keys are rejected while this is off. They can only be viewed or revoked while it&apos;s on, but turning it on makes all of them work again, except revoked and expired ones, until you turn it off. You can change this in the <StyledLink href={urlString`/projects/${adminApp.projectId}/api-keys-app`}>API Keys app</StyledLink>.
      </>}
    />
  );
}

function useApiKeysEnabled() {
  return useAdminApp().useProject().useConfig().apiKeys.enabled;
}

export function UserApiKeysSection({ user }: {
  user: Pick<ServerUser, "listApiKeys"> & TeamPageLister<Pick<ServerTeam, "id" | "displayName">>,
}) {
  const enabled = useApiKeysEnabled().user;

  const load = useCallback(async (): Promise<ApiKeyRow[]> => {
    // The API only returns keys tied to a team membership when asked for that specific team, so without the per-team
    // requests those keys would be missing here and an admin couldn't revoke them.
    const [unrestrictedKeys, teams] = await Promise.all([
      user.listApiKeys(),
      user.listTeams({ limit: teamsPageSize }).then(async (firstPage) => await listAllTeams(user, firstPage)),
    ]);
    const memberKeys = await mapWithConcurrency(teams, memberKeysConcurrency, async (team) => {
      const apiKeys = await user.listApiKeys({ memberTeamId: team.id });
      return apiKeys.map((apiKey) => ({ apiKey, memberTeamName: team.displayName }));
    });
    return [...unrestrictedKeys.map((apiKey) => ({ apiKey, memberTeamName: null })), ...memberKeys.flat()]
      .sort((a, b) => b.apiKey.createdAt.getTime() - a.apiKey.createdAt.getTime());
  }, [user]);

  // The backend rejects every request for a key type that is turned off, so don't even try to load them
  if (!enabled) return <ApiKeysTurnedOffAlert type="User" />;
  return <ApiKeysTable load={load} urlStateKey="userapikeys" />;
}

export function TeamApiKeysSection({ team }: { team: Pick<ServerTeam, "listApiKeys"> }) {
  const enabled = useApiKeysEnabled().team;

  const load = useCallback(async (): Promise<ApiKeyRow[]> => {
    const apiKeys = await team.listApiKeys();
    return apiKeys.map((apiKey) => ({ apiKey, memberTeamName: null }));
  }, [team]);

  if (!enabled) return <ApiKeysTurnedOffAlert type="Team" />;
  return <ApiKeysTable load={load} urlStateKey="teamapikeys" />;
}
