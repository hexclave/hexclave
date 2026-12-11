"use client";

// Internal page for creating, listing, and revoking admin keys on any project.
// The backend does the authorization (see internal/platform-admin-keys/route.tsx).
//
// The reveal dialog lives outside the loaded-project view on purpose: the full
// key exists only in this component's state, so a failed list refresh after
// creating must not unmount it.

import {
  ActionDialog,
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CopyField,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  Typography,
} from "@/components/ui";
import { sendInternalUserRequest } from "@/lib/hexclave-app-internals";
import { useStackApp } from "@hexclave/next";
import { urlString } from "@hexclave/shared/dist/utils/urls";
import { useState } from "react";
import { PageLayout } from "../page-layout";

const ENDPOINT = "/internal/platform-admin-keys";

type AdminKeySet = {
  id: string,
  description: string,
  super_secret_admin_key_last_four: string,
  also_has_secret_server_key: boolean,
  also_has_publishable_client_key: boolean,
  created_at_millis: number,
  expires_at_millis: number,
  manually_revoked_at_millis: number | null,
};

type ProjectAdminKeys = {
  project: { id: string, display_name: string },
  items: AdminKeySet[],
};

type LoadState =
  | { status: "idle" }
  | { status: "forbidden" }
  | { status: "error", message: string }
  | { status: "ok", data: ProjectAdminKeys };

const HOUR_MS = 1000 * 60 * 60;
const DAY_MS = HOUR_MS * 24;
const expiresInOptions = new Map<string, string>([
  [String(HOUR_MS), "1 hour"],
  [String(DAY_MS), "1 day"],
  [String(DAY_MS * 7), "7 days"],
  [String(DAY_MS * 30), "30 days"],
  [String(DAY_MS * 365), "1 year"],
]);
const DEFAULT_EXPIRES_IN = String(DAY_MS);

// Known errors come back as JSON with an `error` field; StatusErrors as plain text.
async function readErrorMessage(response: Response): Promise<string> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body: { error?: unknown } = await response.json();
    if (typeof body.error === "string") return body.error;
  } else {
    const text = await response.text();
    if (text.trim() !== "") return text;
  }
  return `Request failed (${response.status})`;
}

async function fetchProjectAdminKeys(app: object, projectId: string): Promise<LoadState> {
  const response = await sendInternalUserRequest(app, urlString`/internal/platform-admin-keys?project_id=${projectId}`);
  if (response.status === 403) return { status: "forbidden" };
  if (!response.ok) return { status: "error", message: await readErrorMessage(response) };
  return { status: "ok", data: await response.json() };
}

function formatTime(millis: number): string {
  return new Date(millis).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function KeyStatusBadge(props: { set: AdminKeySet }) {
  if (props.set.manually_revoked_at_millis != null) {
    return (
      <div className="space-y-1">
        <Badge variant="secondary">Revoked</Badge>
        <div className="whitespace-nowrap text-xs text-muted-foreground">{formatTime(props.set.manually_revoked_at_millis)}</div>
      </div>
    );
  }
  if (props.set.expires_at_millis <= Date.now()) {
    return <Badge variant="secondary">Expired</Badge>;
  }
  return <Badge variant="success">Active</Badge>;
}

function CreateAdminKeyCard(props: {
  projectId: string,
  onCreated: (fullKey: string) => Promise<void>,
}) {
  const app = useStackApp();
  const [reason, setReason] = useState("");
  const [expiresIn, setExpiresIn] = useState(DEFAULT_EXPIRES_IN);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setError(null);
    const response = await sendInternalUserRequest(app, ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project_id: props.projectId,
        reason,
        expires_at_millis: Date.now() + Number(expiresIn),
      }),
    });
    if (!response.ok) {
      setError(await readErrorMessage(response));
      return;
    }
    const body: { super_secret_admin_key: string } = await response.json();
    setReason("");
    await props.onCreated(body.super_secret_admin_key);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Create admin key</CardTitle>
        <CardDescription>
          {"The reason and your email are saved in the key's description. The project's owners can see it in their Project Keys page."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="admin-key-reason">Reason</Label>
          <Textarea
            id="admin-key-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Debugging support ticket about broken OAuth redirects"
            maxLength={500}
          />
        </div>
        <div className="space-y-2">
          <Label>Expires in</Label>
          <Select value={expiresIn} onValueChange={setExpiresIn}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...expiresInOptions].map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {error != null && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button onClick={create} disabled={reason.trim() === ""}>
          Create admin key
        </Button>
      </CardContent>
    </Card>
  );
}

function RevokeButton(props: { projectId: string, set: AdminKeySet, onRevoked: () => Promise<void> }) {
  const app = useStackApp();
  const [error, setError] = useState<string | null>(null);
  const otherKeys = [
    props.set.also_has_secret_server_key ? "secret server key" : null,
    props.set.also_has_publishable_client_key ? "publishable client key" : null,
  ].filter((key) => key != null);

  return (
    <ActionDialog
      trigger={<Button variant="secondary" size="sm">Revoke</Button>}
      title="Revoke admin key"
      danger
      cancelButton
      okButton={{
        label: "Revoke",
        onClick: async () => {
          setError(null);
          const response = await sendInternalUserRequest(app, `${ENDPOINT}/revoke`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ project_id: props.projectId, api_key_id: props.set.id }),
          });
          if (!response.ok) {
            setError(await readErrorMessage(response));
            return "prevent-close";
          }
          await props.onRevoked();
        },
      }}
    >
      <div className="space-y-3">
        <Typography>
          Revoke the admin key ending in <span className="font-mono">{props.set.super_secret_admin_key_last_four}</span>? Anything using it stops working right away. This cannot be undone.
        </Typography>
        {otherKeys.length > 0 && (
          <Alert variant="destructive">
            <AlertDescription>
              This key set also holds a {otherKeys.join(" and a ")}, made by the customer. Revoking revokes those too, which may break their app.
            </AlertDescription>
          </Alert>
        )}
        {error != null && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ActionDialog>
  );
}

function AdminKeysTable(props: { projectId: string, items: AdminKeySet[], onChanged: () => Promise<void> }) {
  if (props.items.length === 0) {
    return <Typography type="p" className="text-sm text-muted-foreground">This project has no admin keys.</Typography>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Description</TableHead>
          <TableHead>Key</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Created / Expires</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.items.map((set) => (
          <TableRow key={set.id}>
            <TableCell className="min-w-64 max-w-md">
              <div className="break-words">{set.description}</div>
              {(set.also_has_secret_server_key || set.also_has_publishable_client_key) && (
                <Typography type="p" className="mt-1 text-xs text-muted-foreground">
                  Customer-made set; also holds {[
                    set.also_has_secret_server_key ? "server key" : null,
                    set.also_has_publishable_client_key ? "client key" : null,
                  ].filter((key) => key != null).join(" + ")}
                </Typography>
              )}
            </TableCell>
            <TableCell className="whitespace-nowrap font-mono">…{set.super_secret_admin_key_last_four}</TableCell>
            <TableCell><KeyStatusBadge set={set} /></TableCell>
            <TableCell className="whitespace-nowrap text-xs">
              <div>{formatTime(set.created_at_millis)}</div>
              <div className="text-muted-foreground">{formatTime(set.expires_at_millis)}</div>
            </TableCell>
            <TableCell className="text-right">
              {set.manually_revoked_at_millis == null && (
                <RevokeButton projectId={props.projectId} set={set} onRevoked={props.onChanged} />
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function RevealKeyDialog(props: { projectId: string, fullKey: string, onClose: () => void }) {
  return (
    <ActionDialog
      open
      title="Admin key created"
      okButton={{ label: "Close" }}
      onClose={props.onClose}
      preventClose
      confirmText="I've copied the key. I understand it won't be shown again."
    >
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            This key has full admin access to the project. Copy it now; it is not stored anywhere you can read it again.
          </AlertDescription>
        </Alert>
        <CopyField type="input" label="Project ID" value={props.projectId} monospace />
        <CopyField type="input" label="Super secret admin key" value={props.fullKey} monospace isSecret />
      </div>
    </ActionDialog>
  );
}

export default function PageClient() {
  const app = useStackApp();
  const [projectIdInput, setProjectIdInput] = useState("");
  const [state, setState] = useState<LoadState>({ status: "idle" });
  const [revealed, setRevealed] = useState<{ projectId: string, fullKey: string } | null>(null);

  const load = async (projectId: string) => {
    setState(await fetchProjectAdminKeys(app, projectId));
  };

  return (
    <PageLayout
      title="Admin Keys"
      description="Create, list, and revoke super secret admin keys for any project. Internal only."
    >
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => e.preventDefault()}
      >
        <div className="flex-1 space-y-2">
          <Label htmlFor="admin-keys-project-id">Project ID</Label>
          <Input
            id="admin-keys-project-id"
            value={projectIdInput}
            onChange={(e) => setProjectIdInput(e.target.value)}
            placeholder="Project ID"
            className="font-mono"
          />
        </div>
        <Button type="submit" onClick={async () => await load(projectIdInput.trim())} disabled={projectIdInput.trim() === ""}>
          Load
        </Button>
      </form>

      {state.status === "forbidden" && (
        <Alert>
          <AlertDescription>This page is only available to Hexclave platform admins.</AlertDescription>
        </Alert>
      )}

      {state.status === "error" && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}

      {state.status === "ok" && (
        <div className="space-y-6">
          <Typography type="p" className="text-sm">
            <span className="font-semibold">{state.data.project.display_name}</span>{" "}
            <span className="font-mono text-muted-foreground">{state.data.project.id}</span>
          </Typography>

          <CreateAdminKeyCard
            // Keyed so a half-typed reason doesn't carry over to another project.
            key={state.data.project.id}
            projectId={state.data.project.id}
            onCreated={async (fullKey) => {
              setRevealed({ projectId: state.data.project.id, fullKey });
              await load(state.data.project.id);
            }}
          />

          <Card>
            <CardHeader>
              <CardTitle>Admin keys on this project</CardTitle>
              <CardDescription>Every key set with an admin key, including ones the customer made. Newest first.</CardDescription>
            </CardHeader>
            <CardContent>
              <AdminKeysTable projectId={state.data.project.id} items={state.data.items} onChanged={async () => await load(state.data.project.id)} />
            </CardContent>
          </Card>
        </div>
      )}

      {revealed != null && (
        <RevealKeyDialog projectId={revealed.projectId} fullKey={revealed.fullKey} onClose={() => setRevealed(null)} />
      )}
    </PageLayout>
  );
}
