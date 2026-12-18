import { Button, Typography } from "@hexclave/ui";
import { Component, ReactNode, Suspense, useState } from "react";
import { CreateApiKeyDialog, ShowApiKeyDialog } from "../../../components/api-key-dialogs";
import { ApiKeyTable } from "../../../components/api-key-table";
import { UserApiKeyFirstView } from "../../../lib/hexclave-app/api-keys";
import { Team } from "../../../lib/hexclave-app/teams";
import { useStackApp, useUser } from "../../../lib/hooks";
import { useTranslation } from "../../../lib/translations";
import { Section } from "../section";

export function MemberApiKeysSection(props: { team: Team }) {
  const project = useStackApp().useProject();
  return project.config.allowUserApiKeys ? <MemberApiKeys team={props.team} /> : null;
}

class KeyListBoundary extends Component<{ children: ReactNode, fallback: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function MemberKeyList({ team }: { team: Team }) {
  const user = useUser({ or: "redirect" });
  const apiKeys = user.useApiKeys({ memberTeamId: team.id });
  return <ApiKeyTable apiKeys={apiKeys} />;
}

function MemberApiKeys({ team }: { team: Team }) {
  const { t } = useTranslation();
  const user = useUser({ or: "redirect" });
  const [open, setOpen] = useState(false);
  const [createdKey, setCreatedKey] = useState<UserApiKeyFirstView | null>(null);
  const description = t("These keys act as you only in this team. They stop working if you leave or are removed.");

  return (
    <>
      <Section title={t("Personal API keys for this team")} description={description}>
        <Button onClick={() => setOpen(true)}>{t("Create personal API key")}</Button>
      </Section>
      <KeyListBoundary fallback={<Typography role="alert" variant="destructive">{t("Could not load personal API keys. Reload the page to try again.")}</Typography>}>
        <Suspense fallback={<Typography role="status">{t("Loading personal API keys…")}</Typography>}>
          <MemberKeyList team={team} />
        </Suspense>
      </KeyListBoundary>
      <CreateApiKeyDialog<"user">
        open={open}
        onOpenChange={setOpen}
        description={description}
        createApiKey={options => user.createApiKey({ ...options, memberTeamId: team.id })}
        onKeyCreated={setCreatedKey}
      />
      <ShowApiKeyDialog<"user"> apiKey={createdKey} onClose={() => setCreatedKey(null)} />
    </>
  );
}
