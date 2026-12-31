import { Button, Typography } from "@hexclave/ui";
import { useState } from "react";
import { useStackApp, type Passkey } from "../../..";
import { useUser } from "../../../lib/hooks";
import { useTranslation } from "../../../lib/translations";
import { EditableText } from "../editable-text";
import { Section } from "../section";

export function PasskeySection(props?: {
  mockMode?: boolean,
}) {
  const { t } = useTranslation();
  const user = useUser({ or: props?.mockMode ? 'return-null' : "throw" });

  // In mock mode, show a placeholder message
  if (props?.mockMode && !user) {
    return (
      <Section
        title={t("Passkey")}
        description={t("Passkey management is not available in demo mode.")}
      >
        <Typography variant='secondary'>{t("Passkey management is not available in demo mode.")}</Typography>
      </Section>
    );
  }

  if (!user) {
    return null; // This shouldn't happen in non-mock mode due to throw
  }
  const hexclaveApp = useStackApp();
  const project = hexclaveApp.useProject();
  const contactChannels = user.useContactChannels();
  const passkeys = user.usePasskeys();
  const [confirmingPasskeyId, setConfirmingPasskeyId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [registrationError, setRegistrationError] = useState<string | null>(null);

  const isLastAuth = passkeys.length === 1 && !user.hasPassword && user.oauthProviders.length === 0 && !user.otpAuthEnabled;

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  const hasValidEmail = contactChannels.filter(x => x.type === 'email' && x.isVerified && x.usedForAuth).length > 0;

  if (!project.config.passkeyEnabled) {
    return null;
  }

  const handleAddNewPasskey = async () => {
    const result = await user.registerPasskey();
    setRegistrationError(result.status === "error" ? result.error.message : null);
  };

  const getDefaultPasskeyName = (passkey: Passkey) => passkey.isSynced ? t("Synced passkey") : t("Single-device passkey");

  const handleDelete = async (passkey: Passkey) => {
    // Only one deletion may run at a time, as isLastAuth is outdated until the list has refreshed. Otherwise, overlapping
    // deletions could remove the user's last sign-in method.
    setIsDeleting(true);
    try {
      await passkey.delete();
    } finally {
      setIsDeleting(false);
    }
  };

  const handleRename = async (passkey: Passkey, newName: string) => {
    const displayName = newName.trim();
    // An empty name resets the passkey to its default label, which we also never want to store as if the user had chosen it
    await passkey.update({ displayName: displayName === "" || displayName === getDefaultPasskeyName(passkey) ? null : displayName });
  };

  return (
    <Section title={t("Passkeys")} description={t("Sign in with your fingerprint, face, screen lock, or security key. You can add one passkey per device or password manager.")}>
      {passkeys.map((passkey) => (
        <div key={passkey.id} className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 w-full'>
          <div className='[overflow-wrap:anywhere]'>
            <EditableText
              value={passkey.displayName ?? getDefaultPasskeyName(passkey)}
              label={t("Rename {name}", { name: passkey.displayName ?? getDefaultPasskeyName(passkey) })}
              onSave={async (newName) => await handleRename(passkey, newName)}
            />
            <Typography variant='secondary' type='footnote'>
              {t("Added {date}", { date: passkey.createdAt.toLocaleDateString() })}
            </Typography>
          </div>
          {!isLastAuth && (confirmingPasskeyId === passkey.id ? (
            <div className='flex gap-2'>
              <Button variant='destructive' disabled={isDeleting} onClick={async () => await handleDelete(passkey)}>{t("Delete")}</Button>
              <Button variant='secondary' onClick={() => setConfirmingPasskeyId(null)}>{t("Cancel")}</Button>
            </div>
          ) : (
            <Button variant='secondary' disabled={isDeleting} onClick={() => setConfirmingPasskeyId(passkey.id)}>{t("Delete")}</Button>
          ))}
        </div>
      ))}
      {isLastAuth && (
        <Typography variant='secondary' type='label'>{t("You cannot delete this passkey as it is currently your only sign-in method.")}</Typography>
      )}
      {hasValidEmail ? (
        <Button onClick={handleAddNewPasskey} variant='secondary'>{t("Add new passkey")}</Button>
      ) : (
        <Typography variant='secondary' type='label'>{t("To enable Passkey sign-in, please add a verified sign-in email.")}</Typography>
      )}
      {registrationError != null && (
        <Typography variant='destructive' type='label'>{registrationError}</Typography>
      )}
    </Section>
  );
}
