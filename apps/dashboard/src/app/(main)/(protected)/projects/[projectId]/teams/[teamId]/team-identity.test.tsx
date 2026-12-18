// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TeamIdentitySection } from "./team-identity";
import { teamIdentityApi, type TeamIdentity } from "./team-identity-api";

const adminApp = vi.hoisted(() => ({ projectId: "project/1" }));
const request = vi.hoisted(() => vi.fn<[app: object, path: string, init: RequestInit], Promise<Response>>());
vi.mock("../../use-admin-app", () => ({ useAdminApp: () => adminApp }));
vi.mock("@/lib/hexclave-app-internals", () => ({ sendInternalAdminRequest: request }));
vi.mock("@/components/router", () => ({ useRouterConfirm: () => ({ setNeedConfirm: vi.fn() }) }));
vi.mock("@/components/link", () => ({ StyledLink: "a" }));

const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});
afterAll(() => {
  if (scrollIntoView == null) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollIntoView);
});
afterEach(() => {
  cleanup();
  request.mockReset();
});

const path = "/teams/team%2F1/identity";
const settings: TeamIdentity = {
  version: "original/+&",
  provider_id: "company",
  provider_changed: false,
  provider_review: null,
  require_sso: false,
  auto_join: false,
  default_permission_ids: [],
  available_permission_ids: ["reader"],
  available_providers: [{ id: "company", display_name: "Company" }],
  scim_enabled: false,
  scim_base_url: "https://example.com/scim/v2",
};

function openSettings(overrides: Partial<TeamIdentity> = {}) {
  request.mockResolvedValueOnce(Response.json({ ...settings, ...overrides }));
  render(<TeamIdentitySection team={{ id: "team/1", displayName: "Example" }} />);
}

async function chooseProvider(name: string) {
  fireEvent.keyDown(await screen.findByRole("combobox"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name }));
}

async function confirm(label: string) {
  const dialog = within(await screen.findByRole("dialog"));
  const button = dialog.getByRole("button", { name: label });
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.click(button);
}

describe("Team identity settings", () => {
  it("saves only the selected policy after confirming the access change", async () => {
    openSettings({ provider_id: null });
    await chooseProvider("Company (company)");
    expect(request).toHaveBeenCalledWith(adminApp, path, { method: "GET" });
    expect(screen.getByRole("link", { name: "Auth Methods" }).getAttribute("href")).toBe("/projects/project%2F1/auth-methods");
    fireEvent.click(screen.getByRole("switch", { name: "Require SSO" }));
    fireEvent.click(screen.getByRole("switch", { name: "Auto-join" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "reader" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/revokes existing team membership API keys/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    const policy = { provider_id: "company", require_sso: true, auto_join: true, default_permission_ids: ["reader"] };
    request.mockResolvedValueOnce(Response.json({ ...settings, ...policy, version: "saved" }));
    await confirm("Save policy");
    await screen.findByRole("button", { name: "Enable SCIM" });
    expect(request).toHaveBeenLastCalledWith(adminApp, path, expect.objectContaining({ method: "PUT", body: JSON.stringify({ ...policy, expected_version: settings.version }) }));
    fireEvent.click(screen.getByRole("button", { name: "Enable SCIM" }));
    request.mockResolvedValueOnce(Response.json({ message: "Settings changed" }, { status: 409 }));
    await confirm("Enable SCIM");
    expect(await screen.findByText("Settings changed")).toBeTruthy();
    expect(request).toHaveBeenLastCalledWith(adminApp, `${path}/scim-token?expected_version=saved`, { method: "POST" });
    request.mockResolvedValueOnce(Response.json({ ...settings, version: "latest", scim_enabled: true }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and reload settings" }));
    await screen.findByRole("button", { name: "Rotate token" });
    expect(request).toHaveBeenLastCalledWith(adminApp, path, { method: "GET" });
  });

  it("clears flags and permissions when disconnecting", async () => {
    openSettings({ require_sso: true, auto_join: true, default_permission_ids: ["reader"] });
    await chooseProvider("Not connected");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    request.mockResolvedValueOnce(Response.json({ ...settings, provider_id: null }));
    await confirm("Disconnect provider");
    await screen.findByText(/Connect and save an OIDC provider/);
    expect(request).toHaveBeenLastCalledWith(adminApp, path, expect.objectContaining({
      method: "PUT", body: JSON.stringify({ provider_id: null, require_sso: false, auto_join: false, default_permission_ids: [], expected_version: settings.version }),
    }));
  });

  it("requires an explicit trust decision for a changed issuer or client ID", async () => {
    const review = { issuer_url: "https://login.example.com", client_id: "reviewed-client", fingerprint: "a".repeat(64) };
    openSettings({ provider_changed: true, provider_review: review, scim_enabled: true });
    fireEvent.click(await screen.findByRole("button", { name: "Reapprove provider" }));
    expect(await screen.findByText(/revokes the SCIM token and deletes the directory/)).toBeTruthy();
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(review.issuer_url)).toBeTruthy();
    expect(dialog.getByText(review.client_id)).toBeTruthy();
    request.mockResolvedValueOnce(Response.json(settings));
    await confirm("Reapprove provider");
    await screen.findByRole("button", { name: "Enable SCIM" });
    expect(request).toHaveBeenLastCalledWith(adminApp, path, expect.objectContaining({ method: "PUT", body: expect.stringContaining('"confirm_provider_change":true') }));
    expect(request.mock.lastCall?.[2].body).toContain(`"expected_provider_fingerprint":"${review.fingerprint}"`);
    expect(request.mock.lastCall?.[2].body).toContain(`"expected_version":"${settings.version}"`);
  });

  it("shows a validation message without closing the policy editor", async () => {
    openSettings({ provider_id: null });
    await chooseProvider("Company (company)");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    request.mockResolvedValueOnce(new Response("Choose only team permissions you can grant.", { status: 400 }));
    await confirm("Save policy");
    expect(await screen.findByText("Choose only team permissions you can grant.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("keeps the confirmed policy unchanged when the provider is already assigned", async () => {
    openSettings({ provider_id: null });
    await chooseProvider("Company (company)");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    request.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await confirm("Save policy");
    expect(await screen.findByText(/already belong to another team/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.lastCall?.[2].body).toContain(`"expected_version":"${settings.version}"`);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(/Connect and save an OIDC provider/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("shows each token only once and confirms before clearing the directory", async () => {
    openSettings({ auto_join: true });
    for (const [label, expected, version] of [["Enable SCIM", "original%2F%2B%26", "enabled"], ["Rotate token", "enabled", "rotated"]]) {
      const token = `test-${label}`;
      fireEvent.click(await screen.findByRole("button", { name: label }));
      request.mockResolvedValueOnce(Response.json({ token, version }));
      await confirm(label);
      expect(request).toHaveBeenLastCalledWith(adminApp, `${path}/scim-token?expected_version=${expected}`, { method: "POST" });
      const field = await screen.findByDisplayValue(token);
      expect(field.getAttribute("type")).toBe("password");
      fireEvent.click(screen.getByRole("button", { name: "I’ve saved the token" }));
      await waitFor(() => expect(screen.queryByDisplayValue(token)).toBeNull());
    }
    const autoJoin = screen.getByRole("switch", { name: "Auto-join" });
    expect(autoJoin.getAttribute("aria-checked")).toBe("false");
    expect(autoJoin.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Revoke token" }));
    expect(await screen.findByText(/Existing team memberships are kept/)).toBeTruthy();
    request.mockResolvedValueOnce(Response.json({ version: "revoked" }));
    await confirm("Revoke token");
    await screen.findByRole("button", { name: "Enable SCIM" });
    expect(autoJoin.hasAttribute("disabled")).toBe(false);
    expect(autoJoin.getAttribute("aria-checked")).toBe("false");
    expect(request).toHaveBeenLastCalledWith(adminApp, `${path}/scim-token?expected_version=rotated`, { method: "DELETE" });
    fireEvent.click(screen.getByRole("button", { name: "Enable SCIM" }));
    request.mockResolvedValueOnce(Response.json({ token: "new-token", version: "enabled-again" }));
    await confirm("Enable SCIM");
    await screen.findByDisplayValue("new-token");
    expect(request).toHaveBeenLastCalledWith(adminApp, `${path}/scim-token?expected_version=revoked`, { method: "POST" });
  });
});

it("shows the backend message without exposing gateway pages or raw JSON", async () => {
  const api = teamIdentityApi(adminApp, "team");
  const conflict = Response.json({ message: "Provider changed", code: "CONFLICT" }, { status: 409 });
  request.mockResolvedValueOnce(conflict);
  await expect(api.load()).rejects.toMatchObject({ message: "Provider changed", cause: conflict });
  request.mockResolvedValueOnce(new Response("<html>Forbidden</html>", { status: 403, headers: { "content-type": "text/html" } }));
  await expect(api.load()).rejects.toThrow(/Could not confirm/);
});
