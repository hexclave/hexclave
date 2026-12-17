"use client";

import { DesignAlert, DesignBadge, DesignButton, DesignCard, DesignDialog, DesignEditableGrid, DesignSelectorDropdown } from "@/components/design-components";
import { StyledLink } from "@/components/link";
import { useRouterConfirm } from "@/components/router";
import { ActionDialog, Checkbox, CopyField, Skeleton, Switch } from "@/components/ui";
import type { ServerTeam } from "@hexclave/next";
import { runAsynchronously } from "@hexclave/shared/dist/utils/promises";
import { Result } from "@hexclave/shared/dist/utils/results";
import { KeyIcon, LockKeyIcon, ShieldCheckIcon, UserPlusIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { useEffect, useId, useMemo, useState } from "react";
import { useAdminApp } from "../../use-admin-app";
import { identityPolicy, teamIdentityApi, type TeamIdentity } from "./team-identity-api";

const noProvider = ":none";
type IdentityAction = "save" | "issue" | "revoke";

export function TeamIdentitySection({ team }: { team: Pick<ServerTeam, "id" | "displayName"> }) {
  const adminApp = useAdminApp();
  const api = useMemo(() => teamIdentityApi(adminApp, team.id), [adminApp, team.id]);
  const [request, setRequest] = useState<Result<TeamIdentity> | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setRequest(null);
    runAsynchronously(async () => {
      const result = await Result.fromPromise(api.load());
      if (current) setRequest(result);
    });
    return () => {
      current = false;
    };
  }, [api, attempt]);

  if (request == null) return <Skeleton className="h-56 w-full" aria-label="Loading team identity settings" />;
  if (request.status === "error") {
    return (
      <DesignAlert variant="error" title="Could not load team identity settings">
        <DesignButton size="sm" variant="secondary" onClick={() => setAttempt(attempt + 1)}>Retry</DesignButton>
      </DesignAlert>
    );
  }

  return <TeamIdentitySettings initial={request.data} api={api} teamName={team.displayName || team.id} reload={() => setAttempt(attempt + 1)} />;
}

function TeamIdentitySettings({ initial, api, teamName, reload }: {
  reload: () => void,
  initial: TeamIdentity,
  api: ReturnType<typeof teamIdentityApi>,
  teamName: string,
}) {
  const adminApp = useAdminApp();
  const [settings, setSettings] = useState(initial);
  const [policy, setPolicy] = useState(identityPolicy(initial));
  const [action, setAction] = useState<IdentityAction | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const { setNeedConfirm } = useRouterConfirm();
  const providerInputId = useId();
  const providers = settings.available_providers.map(provider => ({
    value: provider.id,
    label: provider.display_name === provider.id ? provider.id : `${provider.display_name} (${provider.id})`,
  }));
  const unavailable = settings.provider_id != null && !providers.some(provider => provider.value === settings.provider_id);
  const missingPermissions = policy.default_permission_ids.filter(id => !settings.available_permission_ids.includes(id));
  const providerChanged = policy.provider_id !== settings.provider_id;
  const dirty = providerChanged || policy.require_sso !== settings.require_sso || policy.auto_join !== settings.auto_join
    || policy.default_permission_ids.length !== settings.default_permission_ids.length
    || policy.default_permission_ids.some(id => !settings.default_permission_ids.includes(id));
  const review = settings.provider_changed && !providerChanged && !unavailable ? settings.provider_review : null;
  const reapprove = review != null;
  const revokesKeys = providerChanged || reapprove || (policy.require_sso && !settings.require_sso);
  const issueLabel = settings.scim_enabled ? "Rotate token" : "Enable SCIM";

  useEffect(() => {
    setNeedConfirm(dirty || token != null || action != null);
    return () => setNeedConfirm(false);
  }, [dirty, token, action, setNeedConfirm]);

  const actions = {
    save: {
      label: policy.provider_id == null ? "Disconnect provider" : reapprove ? "Reapprove provider" : "Save policy",
      warning: (
        <div className="space-y-2">
          {policy.provider_id == null ? (
            <p>This disconnects the provider and clears SSO enforcement, auto-join and default permissions.</p>
          ) : (
            <>
              {providerChanged && <p>Connect this team to <strong>{policy.provider_id}</strong>.{settings.provider_id != null && " Existing team SSO grants will be reset."}</p>}
              {reapprove && (
                <div className="break-all">
                  <p>This trusts the following settings for <strong>{policy.provider_id}</strong> and resets existing team SSO grants.</p>
                  <p>Issuer: <code>{review.issuer_url}</code></p>
                  <p>Client ID: <code>{review.client_id}</code></p>
                </div>
              )}
              {reapprove && settings.scim_enabled && <p>This also revokes the SCIM token and deletes the directory. Team memberships are kept.</p>}
              <p>{policy.require_sso ? <>Members who cannot sign in with <strong>{policy.provider_id}</strong> will lose access. Test sign-in first.</> : "Team access will not require SSO."}</p>
              {policy.auto_join && (!settings.scim_enabled || reapprove) && <p>Anyone who signs in with <strong>{policy.provider_id}</strong> can join this team.</p>}
              <p>New SSO members receive these team permissions: {policy.default_permission_ids.join(", ") || "none"}.</p>
            </>
          )}
          {revokesKeys && <p>This change revokes existing team membership API keys. Project admins can still recover access from the dashboard.</p>}
        </div>
      ),
      confirm: reapprove
        ? "I’ve verified the issuer and client ID shown here."
        : revokesKeys || settings.require_sso !== policy.require_sso ? "I understand the impact on team access." : undefined,
      async submit() {
        const updated = await api.save(policy, review, settings.version);
        setSettings(updated);
        setPolicy(identityPolicy(updated));
      },
    },
    issue: {
      label: issueLabel,
      warning: settings.scim_enabled
        ? "The previous token will stop working immediately. Update your identity provider with the new token to resume sync. Provisioned users are preserved."
        : "This turns off auto-join, resets current team SSO grants and revokes membership API keys. All members, including managers, need an active SCIM record and a verified sign-in to regain team access. Project admins retain dashboard access for recovery.",
      confirm: settings.scim_enabled ? "I understand the old token will be revoked." : "I’m ready to provision members and managers before they sign in.",
      async submit() {
        const { token: newToken, version } = await api.issueToken(settings.version);
        setSettings({ ...settings, version, auto_join: false, scim_enabled: true });
        setPolicy({ ...policy, auto_join: false });
        setToken(newToken);
      },
    },
    revoke: {
      label: "Revoke token",
      warning: "This disables SCIM, stops sync and deletes the team’s SCIM directory. Existing team memberships are kept. Members outside the directory may regain access. Auto-join stays off until you enable it again.",
      confirm: "I understand the directory will be deleted.",
      async submit() {
        const { version } = await api.revokeToken(settings.version);
        setSettings({ ...settings, version, scim_enabled: false });
      },
    },
  };

  return (
    <div className="flex flex-col gap-5">
      <DesignCard
        title="Single sign-on"
        icon={ShieldCheckIcon}
        subtitle="Connect this team to a custom OpenID Connect (OIDC) provider. Each provider can serve only one team."
        actions={settings.require_sso ? <DesignBadge label="SSO required" color="blue" /> : undefined}
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <label htmlFor={providerInputId} className="text-sm font-medium">Identity provider</label>
            <DesignSelectorDropdown
              triggerId={providerInputId}
              value={policy.provider_id ?? noProvider}
              disabled={settings.scim_enabled || (providers.length === 0 && settings.provider_id == null)}
              options={[
                { value: noProvider, label: "Not connected" },
                ...providers,
                ...(unavailable && settings.provider_id != null ? [{ value: settings.provider_id, label: `${settings.provider_id} (unavailable)`, disabled: true }] : []),
              ]}
              size="md"
              className="max-w-md"
              onValueChange={value => setPolicy({ ...policy, provider_id: value === noProvider ? null : value })}
            />
            <p className="text-xs text-muted-foreground">
              {providers.length === 0 && "No eligible providers found. "}
              In <StyledLink href={`/projects/${encodeURIComponent(adminApp.projectId)}/auth-methods`}>Auth Methods</StyledLink>, choose <strong>Add Custom OIDC</strong> and configure the issuer, client credentials and callback URL. Test sign-in before requiring SSO.
            </p>
            {settings.scim_enabled && <p className="text-xs text-muted-foreground">Revoke the SCIM token before changing or disconnecting the provider.</p>}
            {unavailable && <DesignAlert variant="warning" description="The connected provider is unavailable for sign-in. Check its configuration or select another provider." />}
            {reapprove && <DesignAlert variant="warning" description="The provider’s issuer or client ID changed. Review both before reapproving this provider to restore access." />}
          </div>
          {policy.provider_id != null && (
            <>
              <DesignEditableGrid
                columns={1}
                aria-label="SSO policy"
                items={[
                  {
                    type: "custom",
                    name: "Require SSO",
                    icon: <LockKeyIcon />,
                    children: (
                      <div className="flex items-center gap-3">
                        <Switch aria-label="Require SSO" checked={policy.require_sso} onCheckedChange={value => setPolicy({ ...policy, require_sso: value })} />
                        <span className="text-xs text-muted-foreground">Members must sign in through this provider to access the team.</span>
                      </div>
                    ),
                  },
                  {
                    type: "custom",
                    name: "Auto-join",
                    icon: <UserPlusIcon />,
                    children: (
                      <div className="flex items-center gap-3">
                        <Switch aria-label="Auto-join" disabled={settings.scim_enabled} checked={policy.auto_join} onCheckedChange={value => setPolicy({ ...policy, auto_join: value })} />
                        <span className="text-xs text-muted-foreground">{settings.scim_enabled ? "Only active directory users can join while SCIM is enabled." : "Add users to this team when they sign in through this provider."}</span>
                      </div>
                    ),
                  },
                ]}
              />
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Default team permissions</legend>
                <p className="text-xs text-muted-foreground">These replace project defaults for new SSO members. Existing members keep their permissions.</p>
                {missingPermissions.length > 0 && <DesignAlert variant="warning" description="Uncheck unavailable permissions before saving." />}
                <div className="grid max-h-56 gap-2 overflow-y-auto p-1 sm:grid-cols-2">
                  {[...missingPermissions, ...settings.available_permission_ids].map(id => (
                    <label key={id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={policy.default_permission_ids.includes(id)}
                        onCheckedChange={checked => setPolicy({
                          ...policy,
                          default_permission_ids: checked === true ? [...policy.default_permission_ids, id] : policy.default_permission_ids.filter(selected => selected !== id),
                        })}
                      />
                      <span className="break-all">{id}{missingPermissions.includes(id) && " (unavailable)"}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          {(dirty || reapprove) && (
            <div className="flex justify-end gap-2">
              {dirty && <DesignButton variant="secondary" onClick={() => setPolicy(identityPolicy(settings))}>Discard</DesignButton>}
              <DesignButton
                disabled={policy.provider_id != null && (missingPermissions.length > 0 || (unavailable && !providerChanged))}
                onClick={() => setAction("save")}
              >
                {reapprove ? "Reapprove provider" : "Save changes"}
              </DesignButton>
            </div>
          )}
        </div>
      </DesignCard>
      <DesignCard
        title="SCIM provisioning"
        icon={UsersThreeIcon}
        subtitle="Sync team access with your identity provider’s directory."
        actions={<DesignBadge label={settings.scim_enabled ? "Enabled" : "Disabled"} color={settings.scim_enabled ? "green" : "blue"} />}
      >
        {settings.provider_id == null ? (
          <p className="text-sm text-muted-foreground">Connect and save an OIDC provider before enabling SCIM.</p>
        ) : (
          <div className="space-y-4">
            <CopyField type="input" label="SCIM base URL" value={settings.scim_base_url} monospace />
            <p className="text-sm text-muted-foreground">Use this URL and a bearer token in your provider’s SCIM settings. Set each user’s SCIM userName to their verified sign-in email for the first login. Only active directory users can join via SSO.</p>
            {dirty && <p className="text-xs text-muted-foreground">Save or discard your policy changes before managing SCIM.</p>}
            <div className="flex flex-wrap gap-2">
              <DesignButton disabled={dirty || unavailable || reapprove} onClick={() => setAction("issue")}>{issueLabel}</DesignButton>
              {settings.scim_enabled && <DesignButton variant="destructive" disabled={dirty} onClick={() => setAction("revoke")}>Revoke token</DesignButton>}
            </div>
          </div>
        )}
      </DesignCard>
      {action != null && <IdentityConfirmation {...actions[action]} teamName={teamName} reload={reload} onClose={() => setAction(null)} />}
      {token != null && (
        <DesignDialog
          open
          hideTopCloseButton
          title="Save your SCIM token"
          icon={KeyIcon}
          description="This token is shown only once. Store it securely and paste it into your identity provider’s bearer token field."
          footer={<DesignButton onClick={() => setToken(null)}>I’ve saved the token</DesignButton>}
        >
          <div className="space-y-4">
            <CopyField type="input" label="SCIM base URL" value={settings.scim_base_url} monospace />
            <CopyField type="input" label="Bearer token" value={token} isSecret />
          </div>
        </DesignDialog>
      )}
    </div>
  );
}

function IdentityConfirmation({ teamName, label, warning, confirm, submit, reload, onClose }: {
  reload: () => void,
  teamName: string,
  label: string,
  warning: React.ReactNode,
  confirm?: string,
  submit: () => Promise<void>,
  onClose: () => void,
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string, conflict: boolean } | null>(null);

  return (
    <ActionDialog
      open
      title={`${label} for ${teamName}?`}
      description="These changes take effect immediately."
      danger={confirm != null}
      confirmText={confirm}
      preventClose={pending}
      onClose={() => { if (!pending) onClose(); }}
      cancelButton={{ props: { disabled: pending } }}
      okButton={{
        label,
        onClick: async () => {
          setPending(true);
          setError(null);
          const result = await Result.fromPromise(submit());
          setPending(false);
          if (result.status === "error") {
            setError(result.error instanceof Error && result.error.cause instanceof Response
              ? { message: result.error.message, conflict: result.error.cause.status === 409 }
              : { message: "Could not confirm this change. Refresh to check the current team settings before retrying.", conflict: false });
            return "prevent-close";
          }
        },
      }}
    >
      <div className="space-y-3 text-sm">
        {warning}
        {error != null && <DesignAlert variant="error" description={error.message} />}
        {error?.conflict && (
          <DesignButton size="sm" variant="secondary" onClick={reload}>Discard changes and reload settings</DesignButton>
        )}
      </div>
    </ActionDialog>
  );
}
