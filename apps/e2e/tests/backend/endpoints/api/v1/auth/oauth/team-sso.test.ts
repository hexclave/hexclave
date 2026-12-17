import { generateTOTP } from "@oslojs/otp";
import { decodeJwt } from "jose";
import { expect } from "vitest";
import { STACK_BACKEND_BASE_URL, it, localRedirectUrl } from "../../../../../../helpers";
import { localhostUrl } from "../../../../../../helpers/ports";
import { Auth, Project, Team, backendContext, niceBackendFetch } from "../../../../../backend-helpers";
import { getIdentityVersion } from "../../team-identity-utils";

async function createOidcProject(withDirectory = false) {
  await Project.createAndSwitch({ config: { credential_enabled: true, allow_user_api_keys: withDirectory } });
  await Project.updateConfig({
    "auth.oauth.providers.spotify": {
      type: "custom_oidc",
      isShared: false,
      allowSignIn: true,
      allowConnectedAccounts: true,
      clientId: "spotify",
      clientSecret: "MOCK-SERVER-SECRET",
      issuerUrl: localhostUrl("14"),
      customCallbackUrl: localhostUrl("02", "/api/v1/auth/oauth/callback/spotify"),
      scope: withDirectory ? "openid email" : "openid",
    },
  });
}

async function createManagedTeam(existing?: { teamId: string }) {
  const { teamId } = existing ?? await Team.create();
  const path = `/api/v1/teams/${encodeURIComponent(teamId)}/identity`;
  const settings = await niceBackendFetch(path, {
    accessType: "server",
    method: "PUT",
    body: { expected_version: await getIdentityVersion(path), provider_id: "spotify", require_sso: true, auto_join: true, default_permission_ids: [] },
  });
  expect(settings.status).toBe(200);
  return {
    teamId, path, version: settings.body.version,
    async access(accessToken: string) {
      const response = await niceBackendFetch(`${path}/access`, { accessType: "client", userAuth: { accessToken } });
      expect(response.status).toBe(200);
      return response.body;
    },
    async members() {
      const response = await niceBackendFetch(`/api/v1/users?team_id=${encodeURIComponent(teamId)}`, { accessType: "server" });
      expect(response.status).toBe(200);
      return response.body.items;
    },
  };
}

async function exchange(code: string, verifier = Auth.OAuth.testCodeVerifier) {
  const keys = backendContext.value.projectKeys;
  if (keys === "no-project") throw new Error("Expected an OAuth project");
  return await niceBackendFetch("/api/v1/auth/oauth/token", {
    method: "POST",
    accessType: "client",
    body: {
      client_id: keys.projectId,
      client_secret: keys.publishableClientKey,
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: localRedirectUrl,
    },
  });
}

it("enrolls an anonymous upgrade only on successful PKCE and proves only the issued session", async () => {
  await createOidcProject();
  const team = await createManagedTeam();
  const anonymous = await Auth.Anonymous.signUp();
  const { authorizationCode } = await Auth.OAuth.getAuthorizationCode();
  expect(await team.members()).toEqual([]);
  expect((await exchange(authorizationCode, "wrong-verifier")).body.code).toBe("INVALID_AUTHORIZATION_CODE");
  expect(await team.members()).toEqual([]);

  const result = await exchange(authorizationCode);
  expect(result.status).toBe(200);
  expect(await team.members()).toEqual([expect.objectContaining({ id: anonymous.userId })]);
  expect(await team.access(result.body.access_token)).toMatchObject({ allowed: true, sso_verified: true });
  expect((await exchange(authorizationCode)).body.code).toBe("INVALID_AUTHORIZATION_CODE");
  const refreshed = await niceBackendFetch("/api/v1/auth/sessions/current/refresh", {
    method: "POST", accessType: "client", userAuth: { refreshToken: result.body.refresh_token },
  });
  expect(refreshed.status).toBe(200);
  expect(await team.access(refreshed.body.access_token)).toMatchObject({ allowed: true, sso_verified: true });
  const unrelated = await niceBackendFetch("/api/v1/auth/sessions", {
    method: "POST", accessType: "server", body: { user_id: anonymous.userId },
  });
  expect(unrelated.status).toBe(200);
  expect(await team.access(unrelated.body.access_token)).toMatchObject({ allowed: false, sso_verified: false });
});

it("does not enroll or prove a session for an explicit provider link", async () => {
  await createOidcProject();
  const team = await createManagedTeam();
  await Auth.Password.signUpWithEmail();
  const { authorizationCode } = await Auth.OAuth.getAuthorizationCode({ type: "link" });
  const linked = await exchange(authorizationCode);
  expect(linked.status).toBe(200);
  expect(await team.members()).toEqual([]);
  expect(await team.access(linked.body.access_token)).toMatchObject({ allowed: false, sso_verified: false });
});

for (const mfa of [false, true]) {
  it(`includes a previously selected team in the first OIDC token (MFA: ${mfa})`, async () => {
    await createOidcProject();
    await Auth.OAuth.signIn();
    const existing = await Team.createWithCurrentAsCreator();
    const selected = await niceBackendFetch("/api/v1/users/me", {
      accessType: "client", method: "PATCH", body: { selected_team_id: existing.teamId },
    });
    expect(selected.status).toBe(200);
    const totp = mfa ? await Auth.Mfa.setupTotpMfa() : null;
    backendContext.set({ userAuth: null });
    const team = await createManagedTeam(existing);
    const { authorizationCode } = await Auth.OAuth.getAuthorizationCode();
    const response = await exchange(authorizationCode);
    if (totp) expect(response.body.code).toBe("MULTI_FACTOR_AUTHENTICATION_REQUIRED");
    const result = totp ? await niceBackendFetch("/api/v1/auth/mfa/sign-in", {
      method: "POST", accessType: "client",
      body: { code: response.body.details.attempt_code, type: "totp", totp: generateTOTP(totp.totpSecret, 30, 6) },
    }) : response;
    expect(result.status).toBe(200);
    expect(decodeJwt(result.body.access_token).selected_team_id).toBe(team.teamId);
  }, { retry: 1 });
}

it("defers OIDC enrollment until TOTP succeeds and proves the post-MFA session", async () => {
  await createOidcProject();
  const prior = await Auth.OAuth.signIn();
  const { totpSecret } = await Auth.Mfa.setupTotpMfa();
  backendContext.set({ userAuth: null });
  const team = await createManagedTeam();
  const { authorizationCode } = await Auth.OAuth.getAuthorizationCode();
  const challenge = await exchange(authorizationCode);
  expect(challenge.body.code).toBe("MULTI_FACTOR_AUTHENTICATION_REQUIRED");
  expect(await team.members()).toEqual([]);
  const result = await niceBackendFetch("/api/v1/auth/mfa/sign-in", {
    method: "POST", accessType: "client",
    body: { code: challenge.body.details.attempt_code, type: "totp", totp: generateTOTP(totpSecret, 30, 6) },
  });
  expect(result.status).toBe(200);
  expect(await team.access(result.body.access_token)).toMatchObject({ allowed: true, sso_verified: true });
  expect(await team.access(prior.tokenResponse.body.access_token)).toMatchObject({ allowed: false, sso_verified: false });
}, { retry: 1 });

it("removes access and personal keys on SCIM deactivation without restoring old credentials on re-enrollment", async () => {
  await createOidcProject(true);
  const team = await createManagedTeam();
  const issued = await niceBackendFetch(`${team.path}/scim-token?expected_version=${encodeURIComponent(team.version)}`, { method: "POST", accessType: "server" });
  expect(issued.status).toBe(200);
  const { body: settings } = await niceBackendFetch(team.path, { accessType: "server" });
  expect(settings).toMatchObject({ auto_join: false, scim_enabled: true });
  const users = new URL(`${new URL(settings.scim_base_url).pathname}/Users`, STACK_BACKEND_BASE_URL);
  const headers = { authorization: `Bearer ${issued.body.token}`, "content-type": "application/scim+json" };
  const staged = await fetch(users, {
    method: "POST", headers, body: JSON.stringify({ userName: backendContext.value.mailbox.emailAddress }),
  });
  expect(staged.status).toBe(201);
  const employeeUrl = `${users.href}/${encodeURIComponent((await staged.json()).id)}`;
  const setActive = async (active: boolean) => {
    const response = await fetch(employeeUrl, {
      method: "PATCH", headers, body: JSON.stringify({ Operations: [{ op: "replace", path: "active", value: active }] }),
    });
    expect(response.status).toBe(200);
  };
  expect(await team.members()).toEqual([]);
  const login = await Auth.OAuth.signIn();
  const accessToken = login.tokenResponse.body.access_token;
  expect(await team.access(accessToken)).toMatchObject({ allowed: true, sso_verified: true });
  const key = await niceBackendFetch("/api/v1/user-api-keys", {
    accessType: "client", method: "POST", userAuth: { accessToken },
    body: { user_id: "me", member_team_id: team.teamId, description: "Personal CLI", expires_at_millis: null },
  });
  expect(key.status).toBe(200);
  const check = async () => await niceBackendFetch("/api/v1/user-api-keys/check", {
    accessType: "server", method: "POST", body: { api_key: key.body.value, member_team_id: team.teamId },
  });
  expect((await check()).status).toBe(200);
  const userId = (await team.members())[0].id;
  const external = (membershipVersion?: string, accessType: "client" | "server" = "server") => niceBackendFetch(`${team.path}/member-access`, {
    accessType, method: "POST", body: { user_id: userId, membership_version: membershipVersion },
  });
  expect((await external(undefined, "client")).status).toBeGreaterThanOrEqual(400);
  const version = (await external()).body.membership_version;
  expect(version).toMatch(/^[a-f0-9]{64}$/);
  expect((await external(version)).body.allowed).toBe(true);
  await setActive(false);
  expect((await external(version)).body).toEqual({ allowed: false, membership_version: null, revoked: true });
  expect(await team.members()).toEqual([]);
  expect((await team.access(accessToken)).allowed).toBe(false);
  expect((await check()).body.code).toBe("API_KEY_NOT_FOUND");
  await setActive(true);
  backendContext.set({ userAuth: null });
  const fresh = await Auth.OAuth.signIn();
  expect((await team.access(fresh.tokenResponse.body.access_token)).allowed).toBe(true);
  expect((await external(version)).body.allowed).toBe(false);
  expect((await external()).body.allowed).toBe(true);
  expect((await team.access(accessToken)).allowed).toBe(false);
  expect((await check()).body.code).toBe("API_KEY_NOT_FOUND");
  expect((await fetch(employeeUrl, { method: "DELETE", headers })).status).toBe(204);
  expect(await team.members()).toEqual([]);
});
