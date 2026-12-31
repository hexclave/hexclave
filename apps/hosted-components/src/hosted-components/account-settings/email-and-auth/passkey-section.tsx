import { Button, cn } from "~/components/ui";

import { useState } from "react";
import { useStackApp, useUser, type CurrentUser, type Passkey } from "@hexclave/react";
import {
  getButtonRadiusClassName,
  getOutlineButtonClassName,
  useDesign,
} from "../design-context";
import { EditableText } from "../editable-text";
import { Section } from "../section";

export function PasskeySection(props?: {
  mockMode?: boolean,
}) {
  const isInMockMode = !!props?.mockMode;
  const user = useUser({ or: isInMockMode ? 'return-null' : "redirect" });
  const stackApp = useStackApp();
  const project = stackApp.useProject();

  // In mock mode, show a placeholder message
  if (isInMockMode && !user) {
    return (
      <Section
        title="Passkey"
        description="Passkey management is not available in demo mode."
      >
        <span className="text-sm text-muted-foreground">Passkey management is not available in demo mode.</span>
      </Section>
    );
  }

  if (!user) {
    return null;
  }

  if (!project.config.passkeyEnabled) {
    return null;
  }

  return <PasskeySectionInner user={user} />;
}

function getDefaultPasskeyName(passkey: Passkey) {
  return passkey.isSynced ? "Synced passkey" : "Single-device passkey";
}

function PasskeySectionInner({ user }: { user: CurrentUser }) {
  const design = useDesign();
  const contactChannels = user.useContactChannels();
  const passkeys = user.usePasskeys();
  const [confirmingPasskeyId, setConfirmingPasskeyId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [registrationError, setRegistrationError] = useState<string | null>(null);

  const isLastAuth = passkeys.length === 1 && !user.hasPassword && user.oauthProviders.length === 0 && !user.otpAuthEnabled;

  const hasValidEmail = contactChannels.some((x) => x.isVerified && x.usedForAuth);

  const handleAddNewPasskey = async () => {
    const result = await user.registerPasskey();
    setRegistrationError(result.status === "error" ? result.error.message : null);
  };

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
    <Section title="Passkeys" description="Sign in with your fingerprint, face, screen lock, or security key. You can add one passkey per device or password manager.">
      {/* max-w instead of w, as the SDK's injected w-full utility would take precedence over a responsive width */}
      <div className='flex flex-col md:items-end gap-2 w-full md:max-w-[400px]'>
        {passkeys.map((passkey) => (
          <div key={passkey.id} className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 w-full'>
            <div className="[overflow-wrap:anywhere]">
              <EditableText
                value={passkey.displayName ?? getDefaultPasskeyName(passkey)}
                label={`Rename ${passkey.displayName ?? getDefaultPasskeyName(passkey)}`}
                onSave={async (newName) => await handleRename(passkey, newName)}
              />
              <div className="text-xs text-muted-foreground">Added {passkey.createdAt.toLocaleDateString()}</div>
            </div>
            {!isLastAuth && (confirmingPasskeyId === passkey.id ? (
              <div className='flex gap-2'>
                <Button
                  variant='destructive'
                  disabled={isDeleting}
                  onClick={async () => await handleDelete(passkey)}
                  className={cn(getButtonRadiusClassName(design), "text-xs")}
                >
                  Delete
                </Button>
                <Button
                  variant='outline'
                  onClick={() => setConfirmingPasskeyId(null)}
                  className={getOutlineButtonClassName(design, "text-xs")}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                variant='outline'
                disabled={isDeleting}
                onClick={() => setConfirmingPasskeyId(passkey.id)}
                className={getOutlineButtonClassName(design, "text-xs text-red-500 hover:text-red-600")}
              >
                Delete
              </Button>
            ))}
          </div>
        ))}
        {isLastAuth && (
          <span className="text-xs text-muted-foreground/85 leading-relaxed text-left md:text-right">
            You cannot delete this passkey as it is currently your only sign-in method.
          </span>
        )}
        {hasValidEmail ? (
          <Button
            onClick={handleAddNewPasskey}
            variant='outline'
            className={getOutlineButtonClassName(design, "px-4 py-2 w-full transition-colors duration-150 hover:transition-none")}
          >
            Add new passkey
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground/85 leading-relaxed text-left md:text-right">
            To enable Passkey sign-in, please add a verified sign-in email.
          </span>
        )}
        {registrationError != null && (
          <span className="text-xs text-red-500 leading-relaxed text-left md:text-right">{registrationError}</span>
        )}
      </div>
    </Section>
  );
}
