import { urlString } from "@hexclave/shared/dist/utils/urls";
import { it } from "../../../../helpers";
import { Auth, Project, ProjectApiKey, Team, niceBackendFetch } from "../../../backend-helpers";
import { getIdentityVersion } from "./team-identity-utils";

async function createMemberKey(teamId: string, userId = "me", accessType: "client" | "server" = "client") {
  return await niceBackendFetch("/api/v1/user-api-keys", {
    method: "POST",
    accessType,
    body: { user_id: userId, member_team_id: teamId, description: "Build script", expires_at_millis: null },
  });
}

async function checkKey(apiKey: string, memberTeamId?: string) {
  return await niceBackendFetch("/api/v1/user-api-keys/check", {
    method: "POST",
    accessType: "server",
    body: { api_key: apiKey, member_team_id: memberTeamId },
  });
}

it("uses the personal key feature flag even when shared team keys are enabled", async ({ expect }) => {
  await Project.createAndSwitch({ config: { allow_user_api_keys: false, allow_team_api_keys: true } });
  await Auth.fastSignUp();
  const { teamId } = await Team.createWithCurrentAsCreator();
  expect(await createMemberKey(teamId)).toMatchObject({ status: 400, body: "User API keys are not enabled for this project." });
});

it("requires the exact membership for personal keys and never treats them as unrestricted or team keys", async ({ expect }) => {
  await Project.createAndSwitch({ config: { allow_user_api_keys: true, allow_team_api_keys: true } });
  const { userId } = await Auth.fastSignUp();
  const { teamId } = await Team.create();
  const { teamId: otherTeamId } = await Team.createWithCurrentAsCreator();
  expect((await createMemberKey(teamId)).body.code).toBe("TEAM_MEMBERSHIP_NOT_FOUND");
  expect((await createMemberKey(teamId, userId, "server")).body.code).toBe("TEAM_MEMBERSHIP_NOT_FOUND");
  await Team.addMember(teamId, userId);

  const created = await createMemberKey(teamId);
  expect(created).toMatchObject({ status: 200, body: { type: "user", user_id: userId, member_team_id: teamId, value: expect.any(String) } });
  const { id, value } = created.body;
  const metadata = { id, member_team_id: teamId, user_id: userId, value: { last_four: value.slice(-4) } };
  expect(await checkKey(value, teamId)).toMatchObject({ status: 200, body: metadata });
  expect((await checkKey(value)).body.code).toBe("API_KEY_NOT_FOUND");
  expect((await checkKey(value, otherTeamId)).body.code).toBe("API_KEY_NOT_FOUND");
  expect((await ProjectApiKey.Team.check(value)).code).toBe("API_KEY_NOT_FOUND");
  expect((await niceBackendFetch("/api/v1/user-api-keys/check", {
    method: "POST", accessType: "client", body: { api_key: value, member_team_id: teamId },
  })).body.code).toBe("INSUFFICIENT_ACCESS_TYPE");

  const scopedList = await niceBackendFetch(urlString`/api/v1/user-api-keys?user_id=me&member_team_id=${teamId}`, { accessType: "client" });
  expect(scopedList).toMatchObject({ status: 200, body: { items: [metadata] } });
  for (const path of [
    "/api/v1/user-api-keys?user_id=me",
    urlString`/api/v1/user-api-keys?user_id=me&member_team_id=${otherTeamId}`,
    urlString`/api/v1/team-api-keys?team_id=${teamId}`,
  ]) {
    expect((await niceBackendFetch(path, { accessType: "server" })).body.items).toEqual([]);
  }
  const keyPath = urlString`/api/v1/user-api-keys/${id}`;
  expect((await niceBackendFetch(keyPath, { accessType: "client" })).body).toMatchObject(metadata);
  expect((await niceBackendFetch(keyPath, {
    method: "PATCH", accessType: "client", body: { member_team_id: otherTeamId },
  })).body.code).toBe("SCHEMA_ERROR");
  expect((await niceBackendFetch(urlString`/api/v1/team-api-keys/${id}?team_id=${teamId}`, {
    method: "PATCH", accessType: "server", body: { revoked: true },
  })).body.code).toBe("API_KEY_NOT_FOUND");
  expect((await niceBackendFetch(keyPath, { method: "PATCH", accessType: "client", body: { revoked: true } })).status).toBe(200);
  expect((await checkKey(value, teamId)).body.code).toBe("API_KEY_REVOKED");
  const { createUserApiKeyResponse: expired } = await ProjectApiKey.User.create({
    user_id: userId, member_team_id: teamId, description: "Expired", expires_at_millis: 0,
  });
  expect((await checkKey(expired.body.value, teamId)).body.code).toBe("API_KEY_EXPIRED");
});

it("keeps personal keys private from teammates and permanently invalidates them on removal", async ({ expect }) => {
  await Project.createAndSwitch({ config: { allow_user_api_keys: true, allow_team_api_keys: false } });
  const { userId } = await Auth.fastSignUp();
  const { teamId } = await Team.createWithCurrentAsCreator();
  const key = await createMemberKey(teamId);
  expect(key.status).toBe(200);
  const { userId: otherUserId } = await Auth.fastSignUp();
  await Team.addMember(teamId, otherUserId);
  await Team.addPermission(teamId, otherUserId, "$manage_api_keys");
  expect((await createMemberKey(teamId, userId)).status).toBe(403);
  expect((await niceBackendFetch(urlString`/api/v1/user-api-keys?user_id=${userId}&member_team_id=${teamId}`, { accessType: "client" })).status).toBe(403);
  const keyPath = urlString`/api/v1/user-api-keys/${key.body.id}`;
  expect((await niceBackendFetch(keyPath, { accessType: "client" })).status).toBe(403);
  expect((await niceBackendFetch(keyPath, { method: "PATCH", accessType: "client", body: { revoked: true } })).status).toBe(403);
  expect((await checkKey(key.body.value, teamId)).status).toBe(200);
  const removal = await niceBackendFetch(urlString`/api/v1/team-memberships/${teamId}/${userId}`, { method: "DELETE", accessType: "server" });
  expect(removal.status).toBe(200);
  expect((await checkKey(key.body.value, teamId)).body.code).toBe("API_KEY_NOT_FOUND");
  await Team.addMember(teamId, userId);
  expect((await checkKey(key.body.value, teamId)).body.code).toBe("API_KEY_NOT_FOUND");
  expect((await niceBackendFetch(keyPath, { accessType: "server" })).body.code).toBe("API_KEY_NOT_FOUND");
});

it("enforces team SSO on personal and shared key management, including by key ID", async ({ expect }) => {
  await Project.createAndSwitch({ config: { allow_user_api_keys: true, allow_team_api_keys: true } });
  await Project.updateConfig({
    "auth.oauth.providers.corporate": {
      type: "custom_oidc", isShared: false, clientId: "client", clientSecret: "test-secret",
      issuerUrl: "https://identity.example.com", allowSignIn: true, allowConnectedAccounts: false,
    },
  });
  const { userId } = await Auth.fastSignUp();
  const { teamId } = await Team.createWithCurrentAsCreator();
  await Team.addPermission(teamId, userId, "$manage_api_keys");
  const identityPath = urlString`/api/v1/teams/${teamId}/identity`;
  const setPolicy = async (requireSso: boolean) => await niceBackendFetch(identityPath, {
    method: "PUT", accessType: "server",
    body: { expected_version: await getIdentityVersion(identityPath), provider_id: "corporate", require_sso: requireSso, auto_join: false, default_permission_ids: [] },
  });
  expect((await setPolicy(false)).status).toBe(200);
  const personal = await createMemberKey(teamId);
  expect(personal.status).toBe(200);
  const shared = await ProjectApiKey.Team.create({ team_id: teamId, description: "Shared", expires_at_millis: null });
  expect((await setPolicy(true)).status).toBe(200);
  expect((await checkKey(personal.body.value, teamId)).body.code).toBe("API_KEY_REVOKED");
  expect((await createMemberKey(teamId)).status).toBe(403);
  expect((await niceBackendFetch("/api/v1/team-api-keys", {
    method: "POST", accessType: "client", body: { team_id: teamId, description: "Shared", expires_at_millis: null },
  })).status).toBe(403);
  for (const path of [
    urlString`/api/v1/user-api-keys?user_id=me&member_team_id=${teamId}`,
    urlString`/api/v1/team-api-keys?team_id=${teamId}`,
  ]) {
    expect((await niceBackendFetch(path, { accessType: "client" })).status).toBe(403);
  }
  for (const path of [
    urlString`/api/v1/user-api-keys/${personal.body.id}`,
    urlString`/api/v1/team-api-keys/${shared.createTeamApiKeyResponse.body.id}?team_id=${teamId}`,
  ]) {
    expect((await niceBackendFetch(path, { accessType: "client" })).status).toBe(403);
    expect((await niceBackendFetch(path, { accessType: "client", method: "PATCH", body: { revoked: true } })).status).toBe(403);
  }
  const issuedByServer = await createMemberKey(teamId, userId, "server");
  expect(issuedByServer.status).toBe(200);
  expect((await checkKey(issuedByServer.body.value, teamId)).status).toBe(200);
  await Project.updateConfig({ "auth.oauth.providers.corporate.issuerUrl": "https://different.example.com" });
  expect((await checkKey(issuedByServer.body.value, teamId)).body.code).toBe("API_KEY_NOT_FOUND");
  await Project.updateConfig({ "auth.oauth.providers.corporate.issuerUrl": "https://identity.example.com" });
  const enableScim = await niceBackendFetch(urlString`/api/v1/teams/${teamId}/identity/scim-token?expected_version=${await getIdentityVersion(identityPath)}`, { method: "POST", accessType: "server" });
  expect(enableScim.status).toBe(200);
  expect((await checkKey(issuedByServer.body.value, teamId)).body.code).toBe("API_KEY_REVOKED");
  expect((await createMemberKey(teamId, userId, "server")).body.code).toBe("TEAM_MEMBERSHIP_NOT_FOUND");
});
