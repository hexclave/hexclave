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
  expect((await team.getIdentity()).availableProviders).toContainEqual(provider);
  expect(await team.updateIdentity(policy)).toMatchObject({ ...policy, providerChanged: false, scimEnabled: false });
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
  await expect(clientTeam.rotateScimToken()).rejects.toThrow();
  await employee.grantPermission(team, "$remove_members");
  const settings = await clientTeam.getIdentity();
  expect(settings.availableProviders).toEqual([provider]);
  expect(settings.availablePermissionIds).toContain("$update_team");
  await expect(clientTeam.updateIdentity({ ...policy, providerId: null })).rejects.toThrow();
  await expect(clientTeam.updateIdentity({ ...policy, requireSso: true })).rejects.toThrow();
  await expect(clientTeam.updateIdentity({ ...policy, defaultPermissionIds: ["not-allowed"] })).rejects.toThrow();
  await employee.grantPermission(team, "$read_members");
  const updated = { ...policy, autoJoin: true, defaultPermissionIds: ["$read_members"] };
  expect(await clientTeam.updateIdentity(updated)).toMatchObject(updated);
  expect(await team.getIdentity()).toMatchObject(updated);

  const first = await clientTeam.rotateScimToken();
  expect(first.token.length).toBeGreaterThan(0);
  expect(await check()).toEqual(denied);
  const enabled = await team.getIdentity();
  expect(enabled.scimEnabled).toBe(true);
  expect(enabled.autoJoin).toBe(false);
  await expect(team.updateIdentity(updated)).rejects.toThrow();
  expect(new URL(enabled.scimBaseUrl).pathname).toContain(`/${team.id}/v2`);
  expect(JSON.stringify(enabled).includes(first.token)).toBe(false);
  expect((await clientTeam.getIdentityAccess()).allowed).toBe(false);
  expect((await sessionTeam.getIdentityAccess()).allowed).toBe(false);
  await expect(clientTeam.getIdentity()).rejects.toThrow();
  const rotated = await team.rotateScimToken();
  expect(rotated.token === first.token).toBe(false);
  await team.disableScim();
  expect(await clientTeam.getIdentity()).toMatchObject({ scimEnabled: false, autoJoin: false });
  await team.updateIdentity({ ...updated, requireSso: true });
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
  await expect(team.updateIdentity(policy)).rejects.toThrow();
  await project.updateConfig({ "auth.oauth.providers.employee.clientId": "newer" });
  await expect(team.updateIdentity({ ...policy, confirmProviderChange: true, expectedProviderFingerprint: changed.providerReview.fingerprint })).rejects.toThrow();
  const { providerReview } = await team.getIdentity();
  if (!providerReview) throw new Error("Missing refreshed provider review");
  expect(providerReview.clientId).toBe("newer");
  expect(await team.updateIdentity({ ...policy, confirmProviderChange: true, expectedProviderFingerprint: providerReview.fingerprint })).toMatchObject({ ...policy, providerChanged: false, providerReview: null });
}, { timeout: 60_000 });
