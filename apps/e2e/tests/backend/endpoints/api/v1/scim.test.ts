import { STACK_BACKEND_BASE_URL, it } from "../../../../helpers";
import { Project, Team, User, niceBackendFetch } from "../../../backend-helpers";
import { withInternalDatabase } from "./external-db-sync-utils";
import { getIdentityVersion } from "./team-identity-utils";

const userSchema = "urn:ietf:params:scim:schemas:core:2.0:User";
const patchSchema = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const errorSchema = "urn:ietf:params:scim:api:messages:2.0:Error";

async function createDirectory(providerId: string, existingMember?: string) {
  await Project.updateConfig({
    [`auth.oauth.providers.${providerId}`]: {
      type: "custom_oidc", isShared: false, allowSignIn: true,
      clientId: providerId, clientSecret: "test-secret", issuerUrl: "https://login.example.com",
    },
  });
  const { teamId } = await Team.create();
  if (existingMember) await Team.addMember(teamId, existingMember);
  const settingsPath = `/api/v1/teams/${encodeURIComponent(teamId)}/identity`;
  const settings = await niceBackendFetch(settingsPath, {
    accessType: "server", method: "PUT",
    body: { expected_version: await getIdentityVersion(settingsPath), provider_id: providerId, require_sso: true, auto_join: false, default_permission_ids: [] },
  });
  if (settings.status !== 200) throw new Error(`Failed to set up directory: ${settings.status}`);
  const baseUrl = new URL(settings.body.scim_base_url);
  const tokenPath = (version: string) => `${settingsPath}/scim-token?expected_version=${encodeURIComponent(version)}`;
  const disconnect = (version: string) => niceBackendFetch(tokenPath(version), { accessType: "server", method: "DELETE" });
  async function rotate(version: string) {
    const result = await niceBackendFetch(tokenPath(version), { accessType: "server", method: "POST" });
    if (typeof result.body.token !== "string" || typeof result.body.version !== "string") throw new Error(`Failed to issue directory token: ${result.status}`);
    return { token: result.body.token, version: result.body.version };
  }
  const { token, version } = await rotate(settings.body.version);
  async function send(path: string, method = "GET", data?: unknown, bearer: string | null = token) {
    const url = new URL(`${baseUrl.pathname}/${path}`, STACK_BACKEND_BASE_URL);
    const response = await fetch(url, {
      method,
      headers: {
        accept: "application/scim+json",
        ...bearer == null ? {} : { authorization: `Bearer ${bearer}` },
        ...data === undefined ? {} : { "content-type": "application/scim+json; charset=utf-8" },
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const body = response.status === 204 ? await response.text() : await response.json();
    return { status: response.status, headers: response.headers, body };
  }
  return { send, rotate, disconnect, teamId, token, version, baseUrl };
}

it("serves SCIM discovery without Hexclave headers and scopes tokens and users to one directory", async ({ expect }) => {
  const { projectId } = await Project.createAndSwitch();
  const first = await createDirectory("first");
  const second = await createDirectory("second");
  expect(first.baseUrl.pathname).toBe(`/api/v1/scim/${encodeURIComponent(projectId)}/main/${encodeURIComponent(first.teamId)}/v2`);
  const missing = await first.send("ServiceProviderConfig", "GET", undefined, null);
  expect(missing).toMatchObject({ status: 401, body: { schemas: [errorSchema], status: "401" } });
  expect(missing.headers.get("www-authenticate")).toContain("Bearer");
  expect((await second.send("Users", "GET", undefined, first.token)).status).toBe(401);
  const config = await first.send("ServiceProviderConfig");
  expect(config.headers.get("content-type")).toMatch(/^application\/scim\+json/);
  expect(config.body).toMatchObject({ filter: { supported: true }, patch: { supported: true }, bulk: { supported: false } });
  expect((await first.send("Schemas")).body).toMatchObject({ totalResults: 1, Resources: [{ id: userSchema }] });
  expect((await first.send(`Schemas/${encodeURIComponent(userSchema)}`)).body.id).toBe(userSchema);
  expect((await first.send("ResourceTypes")).body.Resources).toMatchObject([{ endpoint: "/Users", schema: userSchema }]);
  expect((await first.send("ResourceTypes/User")).body.id).toBe("User");

  const data = { schemas: [userSchema], userName: "shared@example.com", externalId: "123" };
  const created = await first.send("Users", "POST", data);
  expect(created.status).toBe(201);
  const path = `Users/${encodeURIComponent(created.body.id)}`;
  expect((await second.send(path)).status).toBe(404);
  expect((await second.send(path, "DELETE")).status).toBe(404);
  expect((await second.send("Users", "POST", data)).status).toBe(201);
  const { token: nextToken, version } = await first.rotate(first.version);
  expect((await first.send(path)).status).toBe(401);
  expect((await first.send(path, "GET", undefined, nextToken)).status).toBe(200);
  expect(await first.disconnect(version)).toMatchObject({ status: 200, body: { version: expect.any(String) } });
  expect((await first.send(path, "GET", undefined, nextToken)).status).toBe(401);
});

it("rejects a stale disconnect without removing the replacement directory", async ({ expect }) => {
  await Project.createAndSwitch();
  const directory = await createDirectory("directory");
  const disconnected = await directory.disconnect(directory.version);
  expect(disconnected).toMatchObject({ status: 200, body: { version: expect.any(String) } });
  const replacement = await directory.rotate(disconnected.body.version);
  const created = await directory.send("Users", "POST", { schemas: [userSchema], userName: "replacement@example.com" }, replacement.token);
  expect(created.status).toBe(201);
  expect((await directory.disconnect(directory.version)).status).toBe(409);
  const user = await directory.send(`Users/${encodeURIComponent(created.body.id)}`, "GET", undefined, replacement.token);
  expect(user).toMatchObject({ status: 200, body: { id: created.body.id, userName: "replacement@example.com" } });
});

it("provisions, searches, pages, replaces, patches and deletes SCIM users", async ({ expect }) => {
  await Project.createAndSwitch();
  const { send, baseUrl } = await createDirectory("directory");
  const first = await send("Users", "POST", { schemas: [userSchema], userName: "FIRST@Example.com", externalId: "ABC" });
  expect(first).toMatchObject({ status: 201, body: { schemas: [userSchema], active: true, userName: "first@example.com" } });
  const path = `Users/${encodeURIComponent(first.body.id)}`;
  expect(first.headers.get("location")).toBe(`${baseUrl.href}/${path}`);
  expect(first.body.meta.location).toBe(first.headers.get("location"));
  const second = await send("Users", "POST", { schemas: [userSchema], userName: "second@example.com", externalId: "DEF" });
  expect(second.status).toBe(201);
  const conflict = { status: 409, body: { schemas: [errorSchema], scimType: "uniqueness" } };
  expect(await send("Users", "POST", { userName: "First@example.com" })).toMatchObject(conflict);
  expect(await send(path, "PUT", { userName: "updated@example.com", externalId: "DEF" })).toMatchObject(conflict);
  expect((await send("Users?startIndex=2&count=1")).body).toMatchObject({
    totalResults: 2, startIndex: 2, itemsPerPage: 1, Resources: [{ id: second.body.id }],
  });
  expect((await send("Users?count=0")).body).toMatchObject({ totalResults: 2, Resources: [] });
  for (const filter of ['userName eq "First@example.com"', 'externalId eq "ABC"']) {
    expect((await send(`Users?filter=${encodeURIComponent(filter)}`)).body).toMatchObject({
      totalResults: 1, Resources: [{ id: first.body.id }],
    });
  }
  expect(await send(`Users?filter=${encodeURIComponent('userName eq "a" or active eq true')}`)).toMatchObject({
    status: 400, body: { schemas: [errorSchema], scimType: "invalidFilter" },
  });
  const replaced = await send(path, "PUT", { schemas: [userSchema], userName: "renamed@example.com", displayName: "Renamed" });
  expect(replaced.body).toMatchObject({ id: first.body.id, userName: "renamed@example.com", displayName: "Renamed" });
  expect(replaced.body).not.toHaveProperty("externalId");
  expect(await send(path, "PATCH", { schemas: [patchSchema], Operations: [
    { op: "replace", path: "active", value: false }, { op: "add", path: "subject", value: "forbidden" },
  ] })).toMatchObject({ status: 400, body: { scimType: "invalidPath" } });
  expect((await send(path)).body.active).toBe(true);
  expect((await send(path, "PATCH", { schemas: [patchSchema], Operations: [
    { op: "Replace", value: { active: false } }, { op: "remove", path: "displayName" },
  ] })).body.active).toBe(false);
  expect((await send(path)).body).not.toHaveProperty("displayName");
  expect(await send(path, "DELETE")).toMatchObject({ status: 204, body: "" });
  expect(await send(path)).toMatchObject({ status: 404, body: { schemas: [errorSchema], status: "404" } });
});

it("only deprovisions a bound account, retaining its binding across deactivation and reactivation", async ({ expect }) => {
  await Project.createAndSwitch();
  const userName = "managed@example.com";
  const { userId } = await User.create({ primary_email: userName, primary_email_verified: true });
  const { send, teamId } = await createDirectory("managed", userId);
  const created = await send("Users", "POST", { schemas: [userSchema], userName, projectUserId: userId, subject: "untrusted" });
  expect(created.status).toBe(201);
  const path = `Users/${encodeURIComponent(created.body.id)}`;
  const setActive = async (active: boolean) => await send(path, "PATCH", {
    schemas: [patchSchema], Operations: [{ op: "Replace", path: "active", value: active }],
  });
  const members = async () => (await niceBackendFetch(`/api/v1/users?team_id=${encodeURIComponent(teamId)}`, { accessType: "server" })).body.items;
  expect((await setActive(false)).status).toBe(200);
  expect(await members()).toMatchObject([{ id: userId }]);
  expect((await setActive(true)).status).toBe(200);
  await withInternalDatabase(async client => {
    const bound = await client.query(`
      UPDATE "TeamDirectoryUser" SET "projectUserId" = $1, subject = 'bound'
      WHERE "teamId" = $2 AND id = $3 AND "projectUserId" IS NULL AND subject IS NULL
    `, [userId, teamId, created.body.id]);
    expect(bound.rowCount).toBe(1);
  });
  const manualRemoval = await niceBackendFetch(`/api/v1/team-memberships/${teamId}/${userId}`, {
    method: "DELETE", accessType: "server",
  });
  expect(manualRemoval.status).toBe(409);
  expect(manualRemoval.body.code).toBe("TEAM_MEMBER_MANAGED_BY_SCIM");
  expect(await members()).toMatchObject([{ id: userId }]);
  for (const attempt of [1, 2]) {
    const disabled = await setActive(false);
    expect(disabled, `deactivation ${attempt}`).toMatchObject({ status: 200, body: { active: false } });
    expect(disabled.body).not.toHaveProperty("subject");
    expect(disabled.body).not.toHaveProperty("projectUserId");
  }
  expect(await members()).toEqual([]);
  expect((await setActive(true)).body.active).toBe(true);
  expect(await members()).toEqual([]);
  await withInternalDatabase(async client => {
    const binding = await client.query(`
      SELECT "projectUserId", subject FROM "TeamDirectoryUser" WHERE "teamId" = $1 AND id = $2
    `, [teamId, created.body.id]);
    expect(binding.rows).toEqual([{ projectUserId: userId, subject: "bound" }]);
  });
  const manual = await niceBackendFetch(`/api/v1/team-memberships/${teamId}/${userId}`, {
    method: "POST", accessType: "server", body: {},
  });
  expect(manual.status).toBe(409);
  expect((await send(path, "DELETE")).status).toBe(204);
  expect(await members()).toEqual([]);
  expect((await niceBackendFetch(`/api/v1/users/${encodeURIComponent(userId)}`, { accessType: "server" })).status).toBe(200);
});

it("rejects email invitations when SCIM controls enrollment even without mandatory SSO", async ({ expect }) => {
  await Project.createAndSwitch();
  const { teamId, version } = await createDirectory("directory");
  const policy = await niceBackendFetch(`/api/v1/teams/${teamId}/identity`, {
    accessType: "server", method: "PUT",
    body: { expected_version: version, provider_id: "directory", require_sso: false, auto_join: false, default_permission_ids: [] },
  });
  expect(policy).toMatchObject({ status: 200, body: { scim_enabled: true } });
  const response = await niceBackendFetch("/api/v1/team-invitations/send-code", {
    accessType: "server", method: "POST",
    body: { email: "employee@example.com", team_id: teamId, callback_url: "http://localhost:12345/some-callback-url" },
  });
  expect(response.status).toBe(409);
});
