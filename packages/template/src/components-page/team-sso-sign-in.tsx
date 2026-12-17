import { Result } from "@hexclave/shared/dist/utils/results";
import { Button, Typography } from "@hexclave/ui";
import { useCallback, useState } from "react";
import { MessageCard } from "../components/message-cards/message-card";
import { IdentityResource } from "../components/team-identity-resource";
import { useInIframe } from "../components/use-in-iframe";
import { useStackApp } from "../lib/hooks";
import { useTranslation } from "../lib/translations";

function signInContinuation() {
  const url = new URL(window.location.href);
  url.searchParams.delete("sso_provider");
  return url.toString();
}

export function TeamSsoSignIn({ providerId, fullPage }: { providerId: string, fullPage?: boolean }) {
  const app = useStackApp();
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const inIframe = useInIframe();
  const load = useCallback(async () => {
    if (!providerId || providerId.length > 256) return null;
    return await app.getTeamSsoProvider(providerId);
  }, [app, providerId]);
  return <MessageCard title={t("Sign in with team SSO")} fullPage={fullPage}>
    <IdentityResource load={load} loading={t("Checking your sign-in link…")} error={t("Could not check your sign-in link.")}>
      {provider => provider === null || provider.id !== providerId
        ? <Typography role="alert" variant="destructive">{t("This sign-in link is not available. Ask your team administrator for a new link.")}</Typography>
        : <>
          <Typography type="h4" className="break-all">{provider.displayName}</Typography>
          <Typography variant="secondary" type="label" className="break-all">{t("Provider ID: {id}", { id: provider.id })}</Typography>
          {inIframe ? <Typography>{t("Open this page in its own tab to sign in with SSO.")}</Typography> : <Button onClick={async () => {
            setFailed(false);
            const result = await Result.fromPromise(app.signInWithOAuth(provider.id, { returnTo: signInContinuation() }));
            setFailed(result.status === "error");
          }}>{t("Continue with SSO")}</Button>}
          {failed && <Typography role="alert" variant="destructive">{t("Could not start SSO. Try again or contact your team administrator.")}</Typography>}
        </>}
    </IdentityResource>
    <Button variant="link" onClick={() => {
      window.location.replace(signInContinuation());
    }}>{t("Back to sign-in")}</Button>
  </MessageCard>;
}
