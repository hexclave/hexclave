import { Result } from "@hexclave/shared/dist/utils/results";
import { ActionDialog, Button, Checkbox, Input, Label, Typography } from "@hexclave/ui";
import { useId, useState } from "react";
import type { Team, TeamIdentity } from "../../..";
import { useTranslation } from "../../../lib/translations";
import { Section } from "../section";

export function ShareField({ label, value, secret }: { label: string, value: string, secret?: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const [show, setShow] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  return <div className={secret ? "rr-block flex flex-col gap-2" : "flex flex-col gap-2"}>
    <Label htmlFor={id}>{label}</Label>
    <div className="flex gap-2 items-center">
      <div className="min-w-0 flex-1">
        <Input id={id} readOnly autoComplete="off" placeholder="••••••••••••" value={secret && !show ? "" : value} onFocus={event => event.target.select()} />
      </div>
      {secret && <Button variant="secondary" onClick={() => setShow(!show)}>{show ? t("Hide") : t("Reveal")}</Button>}
      <Button variant="secondary" onBlur={() => setCopyState("idle")} onClick={async () => {
        const result = await Result.fromThrowingAsync(async () => await navigator.clipboard.writeText(value));
        setCopyState(result.status === "ok" ? "copied" : "failed");
      }}>{copyState === "copied" ? t("Copied") : t("Copy")}</Button>
    </div>
    {copyState === "failed" && <Typography role="alert" variant="destructive" type="label">{t("Clipboard unavailable. Select the value and copy it manually.")}</Typography>}
  </div>;
}

export function IssuedScimToken({ token, baseUrl, onDone }: { token: string, baseUrl: string, onDone: () => void }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  return <div className="flex flex-col gap-4">
    <Typography type="h3">{t("Connect your SCIM directory")}</Typography>
    <Typography>{t("Copy the base URL and bearer token into your identity provider, then provision your own account before signing in. This token cannot be viewed again.")}</Typography>
    <ShareField label={t("SCIM base URL")} value={baseUrl} />
    <ShareField label={t("SCIM bearer token")} value={token} secret />
    <Label className="flex items-center gap-2">
      <Checkbox checked={saved} onCheckedChange={value => setSaved(value === true)} />
      {t("I’ve saved the token securely.")}
    </Label>
    <Button className="self-start" disabled={!saved} onClick={onDone}>{t("Done")}</Button>
  </div>;
}

export function ScimSection({ team, identity, refreshing, onIssue, onSave }: {
  team: Team,
  identity: TeamIdentity,
  refreshing: boolean,
  onIssue: (details: { token: string, baseUrl: string }) => void,
  onSave: (identity: TeamIdentity) => void,
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<{ action: "enable" | "rotate" | "disable", expectedVersion: string } | null>(null);
  const action = pending?.action;
  const stale = pending !== null && pending.expectedVersion !== identity.version;
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const label = identity.scimEnabled ? t("Rotate token") : t("Enable SCIM");
  return <Section title={t("SCIM provisioning")} description={identity.scimEnabled
    ? t("Enabled. Your directory controls who can join and access this team.")
    : t("Provision and remove team members through your identity provider.")}>
    <div className="w-full flex flex-col gap-2">
      <ShareField label={t("SCIM base URL")} value={identity.scimBaseUrl} />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={refreshing} onClick={() => setPending({ action: identity.scimEnabled ? "rotate" : "enable", expectedVersion: identity.version })}>{label}</Button>
        {identity.scimEnabled && <Button variant="destructive" disabled={refreshing} onClick={() => setPending({ action: "disable", expectedVersion: identity.version })}>{t("Disable SCIM")}</Button>}
      </div>
    </div>
    {pending !== null && <ActionDialog open danger cancelButton={{ props: { disabled: saving } }} preventClose={saving} onClose={() => {
      if (saving) return;
      setPending(null);
      setFailed(false);
    }}
    title={action === "disable" ? t("Disable SCIM?") : action === "rotate" ? t("Rotate SCIM token?") : t("Enable SCIM?")}
    description={action === "disable"
      ? t("The token will stop working and directory records and bindings will be deleted. Existing team memberships will remain. Members outside the directory may regain access. Automatic enrollment stays off until you turn it back on.")
      : action === "rotate"
        ? t("The current token will stop working immediately. Existing directory bindings will be preserved. Update your identity provider with the new token.")
        : t("Enabling SCIM turns off automatic enrollment, resets every team SSO session and revokes existing personal keys for this team. Everyone, including team managers, must be provisioned and sign in with a verified directory account. A project administrator can restore access.")}
    confirmText={action === "enable" ? t("I understand I will lose team access until my account is provisioned and I sign in again.") : undefined}
    okButton={{
      props: { disabled: saving || refreshing || stale },
      label: action === "disable" ? t("Disable SCIM") : action === "rotate" ? t("Rotate token") : t("Enable SCIM"),
      onClick: async () => {
        setFailed(false);
        setSaving(true);
        const options = { expectedVersion: pending.expectedVersion };
        const result = await Result.fromPromise<{ version: string, token?: string }>(action === "disable" ? team.disableScim(options) : team.rotateScimToken(options));
        setSaving(false);
        if (result.status === "error") {
          setFailed(true);
          return "prevent-close";
        }
        onSave({ ...identity, version: result.data.version, scimEnabled: action !== "disable", autoJoin: false });
        if (result.data.token !== undefined) {
          onIssue({ token: result.data.token, baseUrl: identity.scimBaseUrl });
        }
      },
    }}>
      {stale && <Typography role="alert" variant="destructive">{t("Settings changed. Close and reopen this dialog to review the latest settings.")}</Typography>}
      {failed && <Typography role="alert" variant="destructive">{t("Could not confirm the change. Reload the settings before trying again.")}</Typography>}
    </ActionDialog>}
  </Section>;
}
