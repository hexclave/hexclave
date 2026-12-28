// @vitest-environment jsdom

import { neverResolve, runAsynchronously } from "@hexclave/shared/dist/utils/promises";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Team, TeamIdentity } from "..";
import { hexclaveAppInternalsSymbol } from "../lib/hexclave-app/common";
import { MemberApiKeysSection } from "./account-settings/teams/member-api-keys-section";
import { TeamAccessGate } from "./account-settings/teams/team-identity-section";
import { TeamSsoSignIn } from "./team-sso-sign-in";

const provider = { id: "employee", displayName: "Employee" };
const signInWithOAuth = vi.fn(async () => {});
const useApiKeys = vi.fn(() => []);
const createApiKey = vi.fn(async () => {
  useApiKeys.mockImplementation(() => {
    throw new Error("List refresh failed");
  });
  return { value: "one-time-secret" };
});

vi.mock("../lib/hooks", () => ({
  useStackApp: () => app,
  useUser: () => ({ usePermission: () => true, useApiKeys, createApiKey }),
}));
const app = {
  [hexclaveAppInternalsSymbol]: { getUrls: () => ({ signIn: "/sign-in" }) },
  useProject: () => ({ config: { allowUserApiKeys: true } }),
  getTeamSsoProvider: async () => provider,
  signInWithOAuth,
};

vi.mock("../lib/translations", () => ({ useTranslation: () => ({ t: (text: string) => text }) }));
vi.mock("../components/message-cards/message-card", () => ({ MessageCard: ({ children }: { children: ReactNode }) => children }));
vi.mock("./account-settings/section", () => ({ Section: "section" }));
vi.mock("../components/api-key-table", () => ({ ApiKeyTable: () => null }));
vi.mock("../components/api-key-dialogs", () => ({
  CreateApiKeyDialog: ({ open, createApiKey, onKeyCreated }: {
    open: boolean, createApiKey: (options: object) => Promise<unknown>, onKeyCreated: (key: unknown) => void,
  }) => open && <button onClick={() => runAsynchronously(async () => onKeyCreated(await createApiKey({})))}>Create</button>,
  ShowApiKeyDialog: ({ apiKey }: { apiKey: { value: string } | null }) => apiKey?.value,
}));
vi.mock("@hexclave/ui", () => ({
  Button: "button", Typography: "div", Label: "label", Input: "input",
  Checkbox: ({ checked, onCheckedChange }: { checked: boolean, onCheckedChange: (checked: boolean) => void }) =>
    <input type="checkbox" checked={checked} onChange={event => onCheckedChange(event.target.checked)} />,
  ActionDialog: ({ children, confirmText, okButton, onClose }: {
    children: ReactNode, confirmText?: string, okButton: { onClick: () => Promise<unknown>, props: { disabled: boolean } }, onClose: () => void,
  }) => <div>{children}{confirmText}<button onClick={onClose}>Cancel</button><button {...okButton.props} onClick={() => runAsynchronously(okButton.onClick)}>Save</button></div>,
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

async function click(text: string) {
  const control = Array.from(container.querySelectorAll("button, label")).find(element => element.textContent === text);
  if (!(control instanceof HTMLElement)) throw new Error(`Missing control: ${text}`);
  await act(async () => control.click());
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function makeTeam(requireSso: boolean, version = "initial", scimEnabled = false) {
  const identity: TeamIdentity = {
    providerId: provider.id, availableProviders: [provider], providerChanged: false, providerReview: null, requireSso,
    version, autoJoin: false, scimEnabled, scimBaseUrl: "/scim", defaultPermissionIds: [], availablePermissionIds: ["read"],
  };
  return {
    id: "team", getIdentity: async () => identity,
    getIdentityAccess: async () => ({ allowed: true, providerId: provider.id, requireSso, ssoVerified: true }),
    updateIdentity: vi.fn(async () => ({ ...identity, version: "saved" })),
    rotateScimToken: vi.fn(async () => ({ token: "new-token", version: "rotated" })),
    disableScim: vi.fn(async () => ({ version: "disabled" })),
  } as unknown as Team;
}

it("keeps the created secret visible when refreshing the key list fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => root.render(<MemberApiKeysSection team={makeTeam(false)} />));
  await click("Create personal API key");
  await click("Create");
  expect(container.textContent).toContain("one-time-secret");
  expect(container.textContent).toContain("Could not load personal API keys");
  expect(createApiKey).toHaveBeenCalledWith({ memberTeamId: "team" });
});

it("keeps draft changes but uses refreshed SSO for untouched fields and new editors", async () => {
  const refreshed = makeTeam(true);
  await act(async () => root.render(<TeamAccessGate team={makeTeam(false)}>{null}</TeamAccessGate>));
  await click("Edit sign-in policy");
  await click("Require team SSO for access");
  expect(container.textContent).toContain("Requiring SSO revokes");
  await click("Cancel");
  await click("Edit sign-in policy");
  await click("read");
  await act(async () => root.render(<TeamAccessGate team={refreshed}>{null}</TeamAccessGate>));
  expect(container.textContent).toContain("SSO required");
  await click("Save");
  expect(refreshed.updateIdentity).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: "initial", requireSso: true, defaultPermissionIds: ["read"] }));
  await click("Cancel");
  await click("Edit sign-in policy");
  expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  await click("Save");
  expect(refreshed.updateIdentity).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersion: "saved" }));
});

it("blocks stale policy and SCIM confirmations until reopened", async () => {
  const refreshed = makeTeam(false, "changed");
  const latest = makeTeam(false, "latest");
  await act(async () => root.render(<TeamAccessGate team={makeTeam(false)}>{null}</TeamAccessGate>));
  await click("Edit sign-in policy");
  await click("read");
  await act(async () => root.render(<TeamAccessGate team={refreshed}>{null}</TeamAccessGate>));
  await click("Save");
  expect(refreshed.updateIdentity).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Settings changed");
  await click("Cancel");
  await click("Enable SCIM");
  await act(async () => root.render(<TeamAccessGate team={latest}>{null}</TeamAccessGate>));
  await click("Save");
  expect(latest.rotateScimToken).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Settings changed");
  await click("Cancel");
  await click("Enable SCIM");
  await click("Save");
  expect(latest.rotateScimToken).toHaveBeenCalledWith({ expectedVersion: "latest" });
  expect(container.textContent).toContain("Connect your SCIM directory");
});

it("blocks SCIM during refresh and uses the disable version for the next write", async () => {
  const team = makeTeam(false, "enabled", true);
  const next = makeTeam(false, "enabled", true);
  const refreshing = makeTeam(false, "enabled", true);
  vi.spyOn(refreshing, "getIdentity").mockReturnValue(neverResolve());
  await act(async () => root.render(<TeamAccessGate team={team}>{null}</TeamAccessGate>));
  await click("Disable SCIM");
  await act(async () => root.render(<TeamAccessGate team={refreshing}>{null}</TeamAccessGate>));
  await click("Save");
  expect(refreshing.disableScim).not.toHaveBeenCalled();
  for (const button of container.querySelectorAll("button")) {
    if (["Rotate token", "Disable SCIM", "Save"].includes(button.textContent)) expect(button.disabled).toBe(true);
  }
  await act(async () => root.render(<TeamAccessGate team={next}>{null}</TeamAccessGate>));
  await click("Save");
  expect(next.disableScim).toHaveBeenCalledWith({ expectedVersion: "enabled" });
  await click("Cancel");
  await click("Enable SCIM");
  await click("Save");
  expect(next.rotateScimToken).toHaveBeenCalledWith({ expectedVersion: "disabled" });
});

it("continues OAuth without the SSO prompt and preserves the redirect and fragment", async () => {
  window.history.replaceState(null, "", "/sign-in?sso_provider=employee&after_auth_return_to=%2Fsettings&other=1#part");
  await act(async () => root.render(<TeamSsoSignIn providerId={provider.id} />));
  await click("Continue with SSO");
  expect(signInWithOAuth).toHaveBeenCalledWith(provider.id, { returnTo: `${window.location.origin}/sign-in?after_auth_return_to=%2Fsettings&other=1#part` });
});
