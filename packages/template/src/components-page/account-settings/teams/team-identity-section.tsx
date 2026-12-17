import { Result } from "@hexclave/shared/dist/utils/results";
import { ActionDialog, Button, Checkbox, Label, Typography } from "@hexclave/ui";
import { ReactNode, useState } from "react";
import type { Team, TeamIdentity, TeamIdentityAccess } from "../../..";
import { IdentityResource } from "../../../components/team-identity-resource";
import { useInIframe } from "../../../components/use-in-iframe";
import { hexclaveAppInternalsSymbol } from "../../../lib/hexclave-app/common";
import { useStackApp, useUser } from "../../../lib/hooks";
import { useTranslation } from "../../../lib/translations";
import { Section } from "../section";
import { IssuedScimToken, ScimSection, ShareField } from "./team-scim-section";

type TokenDetails = { token: string, baseUrl: string };

function TeamSignIn({ team }: { team: Team }) {
  const { t } = useTranslation();
  const inIframe = useInIframe();
  const [failed, setFailed] = useState(false);
  if (inIframe) {
    return <Typography variant="secondary">{t("Open this page in its own tab to sign in with SSO.")}</Typography>;
  }
  return <>
    <Button variant="secondary" onClick={async () => {
      setFailed(false);
      const result = await Result.fromPromise(team.signInWithSso({ returnTo: window.location.href }));
      setFailed(result.status === "error");
    }}>{t("Sign in with team SSO")}</Button>
    {failed && <Typography role="alert" variant="destructive">{t("Could not start SSO. Try again or contact your team administrator.")}</Typography>}
  </>;
}

export function TeamAccessGate({ team, children }: { team: Team, children: ReactNode }) {
  const { t } = useTranslation();
  // TeamPage keys this gate by user and team. Cache refreshes rebuild SDK
  // objects, but should not unmount forms and dialogs for the same membership.
  const [loadAccess] = useState(() => team.getIdentityAccess);
  const [issued, setIssued] = useState<TokenDetails | null>(null);
  if (issued) {
    return <IssuedScimToken {...issued} onDone={() => setIssued(null)} />;
  }
  return <IdentityResource load={loadAccess} loading={t("Checking team access…")} error={t("Could not check your access to this team.")}>
    {access => access.allowed ? <>
      <TeamIdentitySection team={team} access={access} onIssue={setIssued} />
      {children}
    </> : <Section title={t("Team access required")} description={access.providerId === null
      ? t("You no longer have access to this team.")
      : t("Sign in through your team’s identity provider. If your organization uses SCIM, you also need an active directory account.")}>
      {access.providerId !== null && <TeamSignIn team={team} />}
    </Section>}
  </IdentityResource>;
}

function TeamIdentitySection({ team, access, onIssue }: {
  team: Team,
  access: TeamIdentityAccess,
  onIssue: (details: TokenDetails) => void,
}) {
  const { t } = useTranslation();
  const user = useUser({ or: "redirect" });
  const [loadIdentity] = useState(() => team.getIdentity);
  const canUpdate = user.usePermission(team, "$update_team");
  const canRemove = user.usePermission(team, "$remove_members");
  if (!canUpdate || !canRemove) {
    return access.providerId !== null && !access.ssoVerified ? <Section title={t("Single sign-on")}>
      <TeamSignIn team={team} />
    </Section> : null;
  }
  const title = t("Authentication & provisioning");
  if (access.providerId === null) {
    return <Section title={title}>
      <Typography variant="secondary" type="label">{t("Ask a project administrator to assign an OpenID Connect provider before setting up team SSO and SCIM.")}</Typography>
    </Section>;
  }
  return <IdentityResource load={loadIdentity} loading={t("Loading authentication settings…")} error={t("Could not load authentication settings.")}>
    {identity => {
      const provider = identity.availableProviders.find(item => item.id === identity.providerId);
      if (identity.providerChanged || !provider || provider.id !== access.providerId) {
        return <Section title={title}>
          <Typography role="alert" variant="destructive">{t("The identity provider has changed. Reload this page or ask a project administrator to check the assignment.")}</Typography>
        </Section>;
      }
      return <IdentitySettings team={team} initial={identity} provider={provider} verified={access.ssoVerified} onIssue={onIssue} />;
    }}
  </IdentityResource>;
}

function IdentitySettings({ team, initial, provider, verified, onIssue }: {
  team: Team,
  initial: TeamIdentity,
  provider: { id: string, displayName: string },
  verified: boolean,
  onIssue: (details: TokenDetails) => void,
}) {
  const { t } = useTranslation();
  const app = useStackApp();
  const [identity, setIdentity] = useState(initial);
  const [editing, setEditing] = useState(false);
  const link = new URL(app[hexclaveAppInternalsSymbol].getUrls().signIn, window.location.origin);
  link.searchParams.set("sso_provider", provider.id);
  return <>
    <Section title={t("Authentication & provisioning")} description={t("Only project administrators can change the identity provider.")}>
      <div className="w-full flex flex-col gap-2">
        <Typography className="break-all font-medium">{provider.displayName}</Typography>
        {provider.id !== provider.displayName && <Typography className="break-all" type="footnote" variant="secondary">{provider.id}</Typography>}
        <Typography type="label">{identity.requireSso ? t("SSO required") : t("SSO optional")} · {identity.scimEnabled
          ? t("Directory-managed membership")
          : identity.autoJoin ? t("Automatic enrollment on") : t("Automatic enrollment off")}</Typography>
        <ShareField label={t("Employee sign-in link")} value={link.toString()} />
        {verified ? <Typography variant="success" type="label">{t("This session is verified with team SSO.")}</Typography> : <>
          <Typography variant="secondary" type="footnote">{t("Sign in through this provider before requiring SSO for everyone.")}</Typography>
          <TeamSignIn team={team} />
        </>}
        <Button variant="secondary" onClick={() => setEditing(true)}>{t("Edit sign-in policy")}</Button>
      </div>
      {editing && <IdentityPolicyDialog team={team} identity={identity} verified={verified} onSave={setIdentity} onClose={() => setEditing(false)} />}
    </Section>
    <ScimSection team={team} identity={identity} onIssue={onIssue} onDisable={() => setIdentity({ ...identity, scimEnabled: false, autoJoin: false })} />
  </>;
}

function IdentityPolicyDialog({ team, identity, verified, onSave, onClose }: {
  team: Team,
  identity: TeamIdentity,
  verified: boolean,
  onSave: (identity: TeamIdentity) => void,
  onClose: () => void,
}) {
  const { t } = useTranslation();
  const [requireSso, setRequireSso] = useState(identity.requireSso);
  const [autoJoin, setAutoJoin] = useState(!identity.scimEnabled && identity.autoJoin);
  const [permissions, setPermissions] = useState(identity.defaultPermissionIds);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const enabling = requireSso && !identity.requireSso;
  const unavailable = permissions.filter(permission => !identity.availablePermissionIds.includes(permission));
  return <ActionDialog open onClose={saving ? undefined : onClose} preventClose={saving} title={t("Edit sign-in policy")} cancelButton={{ props: { disabled: saving } }}
    confirmText={enabling ? t("Requiring SSO revokes all existing personal keys for this team. Members must sign in through the team provider to regain access.") : undefined}
    okButton={{
      label: t("Save policy"),
      props: unavailable.length > 0 ? { disabled: true } : undefined,
      onClick: async () => {
        setFailed(false);
        setSaving(true);
        const result = await Result.fromPromise(team.updateIdentity({ providerId: identity.providerId, requireSso, autoJoin, defaultPermissionIds: permissions }));
        setSaving(false);
        if (result.status === "error") {
          setFailed(true);
          return "prevent-close";
        }
        onSave(result.data);
      },
    }}
  >
    <div className="flex flex-col gap-4">
      <Label className="flex items-center gap-2">
        <Checkbox disabled={saving || !verified} checked={requireSso} onCheckedChange={value => setRequireSso(value === true)} />
        {t("Require team SSO for access")}
      </Label>
      {!verified && <Typography type="footnote" variant="secondary">{t("Sign in with team SSO before turning on this requirement.")}</Typography>}
      <Label className="flex items-center gap-2">
        <Checkbox disabled={saving || identity.scimEnabled} checked={autoJoin} onCheckedChange={value => setAutoJoin(value === true)} />
        {t("Automatically add new members on SSO sign-in")}
      </Label>
      {identity.scimEnabled && <Typography type="footnote" variant="secondary">{t("Automatic enrollment is off while SCIM is enabled. Only active, provisioned users can join.")}</Typography>}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium mb-1">{t("Default permissions for new members")}</legend>
        <Typography type="footnote" variant="secondary">{t("Only permissions you can grant appear here. Existing members are not changed.")}</Typography>
        {identity.availablePermissionIds.length === 0 && <Typography type="label">{t("No team permissions available.")}</Typography>}
        {identity.availablePermissionIds.map(id => <Label key={id} className="flex items-center gap-2 break-all">
          <Checkbox disabled={saving} checked={permissions.includes(id)} onCheckedChange={value => setPermissions(current => value === true ? [...current, id] : current.filter(item => item !== id))} />
          {id}
        </Label>)}
        {unavailable.length > 0 && <Typography variant="destructive" type="label" className="break-all">{t("Ask a project administrator to update these permissions before saving: {ids}", { ids: unavailable.join(", ") })}</Typography>}
      </fieldset>
      {failed && <Typography role="alert" variant="destructive">{t("Could not save this policy. Check your permissions and SSO session, then try again.")}</Typography>}
    </div>
  </ActionDialog>;
}
