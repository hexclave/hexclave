import { vi } from "vitest";
import { it } from "../helpers";
import { createApp } from "./js-helpers";

it("manages assigned team SSO and checks the end-user session from both SDKs", async ({ expect }) => {
  const { clientApp, serverApp, adminApp } = await createApp({ config: { clientTeamCreationEnabled: true } });
  const project = await adminApp.getProject();
  await project.updateConfig({
    "auth.oauth.providers.employee": {
      type: "custom_oidc", isShared: false, allowSignIn: true, displayName: "Employee sign-in",
      clientId: "employee", clientSecret: "test-secret", issuerUrl: "https://login.example.com",
    },
  });
  const provider = { id: "employee", displayName: "Employee sign-in" };
  const policy = { providerId: provider.id, requireSso: false, autoJoin: false, defaultPermissionIds: [] };
  const team = await serverApp.createTeam({ displayName: "Engineering" });
  expect(await clientApp.getTeamSsoProvider(provider.id)).toBeNull();
  const initial = await team.getIdentity();
  expect(initial.availableProviders).toContainEqual(provider);
  const assigned = await team.updateIdentity({ ...policy, expectedVersion: initial.version });
  expect(assigned).toMatchObject({ ...policy, providerChanged: false, scimEnabled: false });
  expect(assigned.version).not.toBe(initial.version);
  await expect(team.updateIdentity({ ...policy, expectedVersion: initial.version, autoJoin: true })).rejects.toThrow();
  expect(await clientApp.getTeamSsoProvider(provider.id)).toEqual(provider);
  await expect(team.getIdentityAccess()).rejects.toThrow(/current user session/);

  await clientApp.signUpWithCredential({ email: "employee@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  const authorization = await user.getAuthorizationHeader();
  if (!authorization) throw new Error("Missing user session");
  const tokenStore = { headers: new Headers({ authorization }) };
  expect((await team.getIdentityAccess({ tokenStore })).allowed).toBe(false);
  const check = (membershipVersion?: string) => team.checkMemberAccess({ userId: user.id, membershipVersion });
  const denied = { allowed: false, membershipVersion: null, revoked: false };
  expect(await check()).toEqual(denied);
  await team.addUser(user.id);
  const original = await check();
  if (!original.allowed) throw new Error("Expected active membership");
  expect(await check(original.membershipVersion)).toEqual(original);
  await team.removeUser(user.id);
  await team.addUser(user.id);
  expect(await check(original.membershipVersion)).toEqual({ ...denied, revoked: true });
  expect((await check()).allowed).toBe(true);
  const employee = await serverApp.getUser({ tokenStore, or: "throw" });
  const sessionTeam = await employee.getTeam(team.id);
  const clientTeam = await user.getTeam(team.id);
  if (!clientTeam || !sessionTeam) throw new Error("Missing team membership");
  const access = { allowed: true, providerId: provider.id, requireSso: false, ssoVerified: false };
  expect(await clientTeam.getIdentityAccess()).toEqual(access);
  expect(await sessionTeam.getIdentityAccess()).toEqual(access);
  const signIn = vi.spyOn(clientApp, "signInWithOAuth").mockResolvedValue(undefined);
  await clientTeam.signInWithSso({ returnTo: "/settings" });
  expect(signIn).toHaveBeenCalledWith(provider.id, { returnTo: "/settings" });
  signIn.mockRestore();

  await employee.grantPermission(team, "$update_team");
  await expect(clientTeam.getIdentity()).rejects.toThrow();
  await expect(clientTeam.rotateScimToken({ expectedVersion: assigned.version })).rejects.toThrow();
  await employee.grantPermission(team, "$remove_members");
  const settings = await clientTeam.getIdentity();
  expect(settings.availableProviders).toEqual([provider]);
  expect(settings.availablePermissionIds).toContain("$update_team");
  const draft = { ...policy, expectedVersion: settings.version };
  await expect(clientTeam.updateIdentity({ ...draft, providerId: null })).rejects.toThrow();
  await expect(clientTeam.updateIdentity({ ...draft, requireSso: true })).rejects.toThrow();
  await expect(clientTeam.updateIdentity({ ...draft, defaultPermissionIds: ["not-allowed"] })).rejects.toThrow();
  await employee.grantPermission(team, "$read_members");
  const updated = { ...policy, autoJoin: true, defaultPermissionIds: ["$read_members"] };
  const saved = await clientTeam.updateIdentity({ ...updated, expectedVersion: settings.version });
  expect(saved).toMatchObject(updated);
  expect(await team.getIdentity()).toMatchObject({ ...updated, version: saved.version });

  await expect(clientTeam.rotateScimToken({ expectedVersion: settings.version })).rejects.toThrow();
  const first = await clientTeam.rotateScimToken({ expectedVersion: saved.version });
  expect(first.token.length).toBeGreaterThan(0);
  expect(await check()).toEqual(denied);
  const enabled = await team.getIdentity();
  expect(enabled.scimEnabled).toBe(true);
  expect(enabled.autoJoin).toBe(false);
  expect(enabled.version).toBe(first.version);
  await expect(team.updateIdentity({ ...updated, expectedVersion: enabled.version })).rejects.toThrow();
  expect(new URL(enabled.scimBaseUrl).pathname).toContain(`/${team.id}/v2`);
  expect(JSON.stringify(enabled).includes(first.token)).toBe(false);
  expect((await clientTeam.getIdentityAccess()).allowed).toBe(false);
  expect((await sessionTeam.getIdentityAccess()).allowed).toBe(false);
  await expect(clientTeam.getIdentity()).rejects.toThrow();
  const rotated = await team.rotateScimToken({ expectedVersion: first.version });
  expect(rotated.token === first.token).toBe(false);
  expect(rotated.version).not.toBe(first.version);
  await expect(team.disableScim({ expectedVersion: first.version })).rejects.toThrow();
  const disabled = await team.disableScim({ expectedVersion: rotated.version });
  expect(await clientTeam.getIdentity()).toMatchObject({ version: disabled.version, scimEnabled: false, autoJoin: false });
  await team.updateIdentity({ ...updated, expectedVersion: disabled.version, requireSso: true });
  const locked = { ...access, allowed: false, requireSso: true };
  expect(await team.getIdentityAccess({ tokenStore })).toEqual(locked);
  expect(await sessionTeam.getIdentityAccess()).toEqual(locked);
  expect(await clientTeam.getIdentityAccess()).toEqual(locked);

  await project.updateConfig({ "auth.oauth.providers.employee.clientId": "replacement" });
  const changed = await team.getIdentity();
  expect(changed.providerChanged).toBe(true);
  expect(changed.providerReview).toMatchObject({ issuerUrl: "https://login.example.com", clientId: "replacement" });
  if (!changed.providerReview) throw new Error("Missing provider review");
  expect(await clientApp.getTeamSsoProvider(provider.id)).toBeNull();
  await expect(team.updateIdentity({ ...policy, expectedVersion: changed.version })).rejects.toThrow();
  await project.updateConfig({ "auth.oauth.providers.employee.clientId": "newer" });
  const { providerReview, version } = await team.getIdentity();
  await expect(team.updateIdentity({ ...policy, expectedVersion: version, confirmProviderChange: true, expectedProviderFingerprint: changed.providerReview.fingerprint })).rejects.toThrow();
  if (!providerReview) throw new Error("Missing refreshed provider review");
  expect(providerReview.clientId).toBe("newer");
  expect(await team.updateIdentity({ ...policy, expectedVersion: version, confirmProviderChange: true, expectedProviderFingerprint: providerReview.fingerprint })).toMatchObject({ ...policy, providerChanged: false, providerReview: null });
}, { timeout: 60_000 });
