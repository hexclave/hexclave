"use client";
import { TeamSearchTable } from "@/components/data-table/team-search-table";
import { UserPickerTable } from "@/components/data-table/user-picker-table";
import { Link, StyledLink } from "@/components/link";
import {
  DesignAlert,
  DesignCard,
  DesignCategoryTabs,
  DesignEditableGrid,
  type DesignEditableGridItem,
} from "@/components/design-components";
import { Button, Switch } from "@/components/ui";
import { useUpdateConfig } from "@/components/config-update";
import { GearSix, KeyIcon, UsersIcon } from "@phosphor-icons/react";
import { urlString } from "@hexclave/shared/dist/utils/urls";
import { useMemo, useState } from "react";
import { AppEnabledGuard } from "../app-enabled-guard";
import { PageLayout } from "../page-layout";
import { useAdminApp } from "../use-admin-app";

function ViewKeysButton({ href }: { href: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      {/* Kept short because the shared picker tables have a narrow, fixed-width action column */}
      <Link href={href}>Keys</Link>
    </Button>
  );
}

/** Keys can only be listed per owner, so this finds the owner and links to the API Keys tab on their page. */
function ManageKeysCard({ projectId }: { projectId: string }) {
  const [ownerType, setOwnerType] = useState<"users" | "teams">("users");

  return (
    <DesignCard
      title="View and Revoke Keys"
      subtitle="Find the user or team that owns a key"
      icon={KeyIcon}
      glassmorphic
    >
      <div className="flex flex-col gap-4">
        <DesignCategoryTabs
          categories={[{ id: "users", label: "Users" }, { id: "teams", label: "Teams" }]}
          selectedCategory={ownerType}
          onSelect={(id) => setOwnerType(id === "teams" ? "teams" : "users")}
          showBadge={false}
          size="sm"
          glassmorphic={false}
        />
        {ownerType === "users" ? (
          <UserPickerTable action={(user) => <ViewKeysButton href={urlString`/projects/${projectId}/users/${user.id}?tab=api-keys`} />} />
        ) : (
          <TeamSearchTable action={(team) => <ViewKeysButton href={urlString`/projects/${projectId}/teams/${team.id}?tab=api-keys`} />} />
        )}
      </div>
    </DesignCard>
  );
}

export default function PageClient() {
  const hexclaveAdminApp = useAdminApp();
  const project = hexclaveAdminApp.useProject();
  const config = project.useConfig();
  const updateConfig = useUpdateConfig();

  const [localUserApiKeys, setLocalUserApiKeys] = useState<boolean | undefined>(undefined);
  const [localTeamApiKeys, setLocalTeamApiKeys] = useState<boolean | undefined>(undefined);

  const userApiKeysEnabled = localUserApiKeys ?? config.apiKeys.enabled.user;
  const teamApiKeysEnabled = localTeamApiKeys ?? config.apiKeys.enabled.team;

  const hasChanges = useMemo(() =>
    localUserApiKeys !== undefined || localTeamApiKeys !== undefined,
  [localUserApiKeys, localTeamApiKeys]);

  const modifiedKeys = useMemo(() => new Set([
    ...(localUserApiKeys !== undefined ? ["user-api-keys"] : []),
    ...(localTeamApiKeys !== undefined ? ["team-api-keys"] : []),
  ]), [localUserApiKeys, localTeamApiKeys]);

  const handleSave = async () => {
    const configUpdate: Record<string, boolean> = {};
    if (localUserApiKeys !== undefined) {
      configUpdate['apiKeys.enabled.user'] = localUserApiKeys;
    }
    if (localTeamApiKeys !== undefined) {
      configUpdate['apiKeys.enabled.team'] = localTeamApiKeys;
    }
    await updateConfig({
      adminApp: hexclaveAdminApp,
      configUpdate,
      pushable: true,
    });
    setLocalUserApiKeys(undefined);
    setLocalTeamApiKeys(undefined);
  };

  const handleDiscard = () => {
    setLocalUserApiKeys(undefined);
    setLocalTeamApiKeys(undefined);
  };

  const apiKeyItems: DesignEditableGridItem[] = [
    {
      itemKey: "user-api-keys",
      type: "custom",
      icon: <KeyIcon className="h-3.5 w-3.5" />,
      name: "User API Keys",
      tooltip: "Allow users to create API keys for their accounts. Enables user-api-keys backend routes.",
      children: (
        <Switch
          checked={userApiKeysEnabled}
          onCheckedChange={(checked) => {
            if (checked === config.apiKeys.enabled.user) {
              setLocalUserApiKeys(undefined);
            } else {
              setLocalUserApiKeys(checked);
            }
          }}
        />
      ),
    },
    {
      itemKey: "team-api-keys",
      type: "custom",
      icon: <UsersIcon className="h-3.5 w-3.5" />,
      name: "Team API Keys",
      tooltip: "Allow users to create API keys for their teams. Enables team-api-keys backend routes.",
      children: (
        <Switch
          checked={teamApiKeysEnabled}
          onCheckedChange={(checked) => {
            if (checked === config.apiKeys.enabled.team) {
              setLocalTeamApiKeys(undefined);
            } else {
              setLocalTeamApiKeys(checked);
            }
          }}
        />
      ),
    },
  ];

  return (
    <AppEnabledGuard appId="api-keys">
      <PageLayout title="API Keys" description="Configure API key settings and manage your users' and teams' keys">
        <DesignAlert
          variant="info"
          title="About API Keys"
          description={<>
            This app allows your users to create API keys for their accounts and teams. It is helpful if you have your own API that you would like to secure with Hexclave.
            <br /><br />
            If you are looking to create or manage keys for your Hexclave project, head over to the <StyledLink href={`/projects/${project.id}/project-keys`}>Project Keys</StyledLink> settings.
            <br /><br />
            For more information, see the <StyledLink href="https://docs.hexclave.com/guides/apps/api-keys/overview">API Keys docs</StyledLink>.
          </>}
        />

        <DesignCard
          title="Client-Side API Key Creation Settings"
          subtitle="Configure whether clients can create these types of API keys for themselves"
          icon={GearSix}
          glassmorphic
        >
          <DesignEditableGrid
            items={apiKeyItems}
            columns={1}
            deferredSave
            hasChanges={hasChanges}
            onSave={handleSave}
            onDiscard={handleDiscard}
            externalModifiedKeys={modifiedKeys}
            className="gap-y-3"
          />
        </DesignCard>

        <ManageKeysCard projectId={project.id} />
      </PageLayout>
    </AppEnabledGuard>
  );
}
