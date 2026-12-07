import { throwErr } from "@hexclave/shared/dist/utils/errors";
import { describe } from "vitest";
import { it } from "../../../../../helpers";
import {
  Auth,
  INTERNAL_PROJECT_OWNER_TEAM_ID,
  InternalProjectKeys,
  Project,
  Team,
  backendContext,
  niceBackendFetch,
} from "../../../../backend-helpers";

const BASE_PATH = "/api/latest/internal/platform-admin-keys";
const REVOKE_PATH = `${BASE_PATH}/revoke`;
const ONE_DAY_MS = 1000 * 60 * 60 * 24;
const NONEXISTENT_UUID = "00000000-0000-4000-8000-000000000000";

// Project.createAndSwitch also makes one customer key set with client, server
// and admin keys; `customerProjectKeys` are those keys.
async function createCustomerProjectAndSignInAsPlatformAdmin() {
  const { projectId } = await Project.createAndSwitch();
  const customerProjectKeys = backendContext.value.projectKeys;
  if (customerProjectKeys === "no-project") {
    throw new Error("Project.createAndSwitch should have set project keys");
  }
  backendContext.set({ projectKeys: InternalProjectKeys, userAuth: null });
  const { userId } = await Auth.fastSignUp();
  await Team.addMember(INTERNAL_PROJECT_OWNER_TEAM_ID, userId);
  return { customerProjectId: projectId, customerProjectKeys, platformAdminUserId: userId };
}

async function listAdminKeys(projectId: string) {
  return await niceBackendFetch(`${BASE_PATH}?project_id=${encodeURIComponent(projectId)}`, { accessType: "client" });
}

async function createAdminKey(projectId: string, reason = "Debugging a support ticket") {
  return await niceBackendFetch(BASE_PATH, {
    accessType: "client",
    method: "POST",
    body: { project_id: projectId, reason, expires_at_millis: Date.now() + ONE_DAY_MS },
  });
}

async function revokeAdminKey(projectId: string, apiKeyId: string) {
  return await niceBackendFetch(REVOKE_PATH, {
    accessType: "client",
    method: "POST",
    body: { project_id: projectId, api_key_id: apiKeyId },
  });
}

/** Calls an admin-only endpoint on `projectId` authenticated by nothing but the given admin key. */
async function fetchWithOnlyAdminKey(projectId: string, superSecretAdminKey: string) {
  return await backendContext.with(
    { projectKeys: { projectId, superSecretAdminKey }, userAuth: null },
    async () => await niceBackendFetch("/api/v1/internal/api-keys", { accessType: "admin" }),
  );
}

/** Calls a server-only endpoint on `projectId` authenticated by nothing but the given server key. */
async function fetchWithOnlyServerKey(projectId: string, secretServerKey: string) {
  return await backendContext.with(
    { projectKeys: { projectId, secretServerKey }, userAuth: null },
    async () => await niceBackendFetch("/api/v1/users", { accessType: "server" }),
  );
}

describe("internal platform admin keys", () => {
  it("rejects every route for anyone who isn't a signed-in platform admin on the internal project", async ({ expect }) => {
    const { projectId: customerProjectId } = await Project.createAndSwitch();

    // Signed into a customer project, using that project's keys.
    await Auth.fastSignUp();
    const fromCustomerProject = await createAdminKey(customerProjectId);
    expect(fromCustomerProject.status).toBe(401);
    expect(fromCustomerProject.body.code).toBe("EXPECTED_INTERNAL_PROJECT");

    // The internal project's publishable key with no session.
    backendContext.set({ projectKeys: InternalProjectKeys, userAuth: null });
    const unauthenticated = await listAdminKeys(customerProjectId);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body.code).toBe("USER_AUTHENTICATION_REQUIRED");

    // The case that matters: a signed-in internal-project user who is NOT on the
    // platform team. The internal project's publishable key is public, so this
    // is the account anyone could make for themselves.
    await Auth.fastSignUp();
    const list = await listAdminKeys(customerProjectId);
    expect(list.status).toBe(403);
    const create = await createAdminKey(customerProjectId);
    expect(create.status).toBe(403);
    const revoke = await revokeAdminKey(customerProjectId, NONEXISTENT_UUID);
    expect(revoke.status).toBe(403);
  });

  it("creates a working admin key for another project, recording who made it and why", async ({ expect }) => {
    const { customerProjectId, platformAdminUserId } = await createCustomerProjectAndSignInAsPlatformAdmin();

    const create = await createAdminKey(customerProjectId, "Investigating a broken OAuth config");
    expect(create.status).toBe(200);
    const fullKey: string = create.body.super_secret_admin_key;
    expect(fullKey).toMatch(/^sak_/);
    expect(create.body.key_set).toMatchObject({
      super_secret_admin_key_last_four: fullKey.slice(-4),
      also_has_secret_server_key: false,
      also_has_publishable_client_key: false,
      manually_revoked_at_millis: null,
    });
    // fastSignUp users have no email, so the creator is recorded by user ID.
    expect(create.body.key_set.description).toContain(platformAdminUserId);
    expect(create.body.key_set.description).toContain("Investigating a broken OAuth config");

    // The key is a real admin key on the customer's project, and the customer
    // can see it in their own Project Keys list.
    const asCustomerAdmin = await fetchWithOnlyAdminKey(customerProjectId, fullKey);
    expect(asCustomerAdmin.status).toBe(200);
    expect(asCustomerAdmin.body.items.map((item: { id: string }) => item.id)).toContain(create.body.key_set.id);
  });

  it("lists every admin key set on the project, including customer-made ones, without the full keys", async ({ expect }) => {
    const { customerProjectId, customerProjectKeys } = await createCustomerProjectAndSignInAsPlatformAdmin();
    const create = await createAdminKey(customerProjectId);
    expect(create.status).toBe(200);

    const list = await listAdminKeys(customerProjectId);
    expect(list.status).toBe(200);
    expect(list.body.project.id).toBe(customerProjectId);
    // Newest first: ours, then the customer-made set.
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0].id).toBe(create.body.key_set.id);
    expect(list.body.items[1]).toMatchObject({
      also_has_secret_server_key: true,
      also_has_publishable_client_key: true,
    });
    const serializedList = JSON.stringify(list.body);
    expect(serializedList).not.toContain(create.body.super_secret_admin_key);
    expect(serializedList).not.toContain(customerProjectKeys.superSecretAdminKey);
  });

  it("revokes an admin key, and a second revoke keeps the first revocation time", async ({ expect }) => {
    const { customerProjectId } = await createCustomerProjectAndSignInAsPlatformAdmin();
    const create = await createAdminKey(customerProjectId);
    expect(create.status).toBe(200);

    const revoke = await revokeAdminKey(customerProjectId, create.body.key_set.id);
    expect(revoke.status).toBe(200);
    expect(revoke.body.manually_revoked_at_millis).toEqual(expect.any(Number));

    const afterRevoke = await fetchWithOnlyAdminKey(customerProjectId, create.body.super_secret_admin_key);
    expect(afterRevoke.status).toBe(401);

    const secondRevoke = await revokeAdminKey(customerProjectId, create.body.key_set.id);
    expect(secondRevoke.status).toBe(200);
    expect(secondRevoke.body.manually_revoked_at_millis).toBe(revoke.body.manually_revoked_at_millis);
  });

  it("revoking a customer-made set revokes the customer's server key in it too", async ({ expect }) => {
    // The page's revoke warning claims this.
    const { customerProjectId, customerProjectKeys } = await createCustomerProjectAndSignInAsPlatformAdmin();
    const secretServerKey = customerProjectKeys.secretServerKey ?? throwErr("Project.createAndSwitch should have made a server key");
    expect((await fetchWithOnlyServerKey(customerProjectId, secretServerKey)).status).toBe(200);

    const list = await listAdminKeys(customerProjectId);
    const customerSet = list.body.items.find((item: { also_has_secret_server_key: boolean }) => item.also_has_secret_server_key);
    expect(customerSet).toBeDefined();
    expect((await revokeAdminKey(customerProjectId, customerSet.id)).status).toBe(200);

    expect((await fetchWithOnlyServerKey(customerProjectId, secretServerKey)).status).toBe(401);
  });

  it("won't revoke a key set that has no admin key, or one from a different project", async ({ expect }) => {
    const { customerProjectId: otherProjectId } = await createCustomerProjectAndSignInAsPlatformAdmin();
    const otherProjectKey = await createAdminKey(otherProjectId);
    expect(otherProjectKey.status).toBe(200);

    const { customerProjectId, customerProjectKeys } = await createCustomerProjectAndSignInAsPlatformAdmin();

    // A customer-made set with only a server key. The page never lists it, so
    // the revoke route must not reach it either.
    const serverOnlySet = await backendContext.with(
      { projectKeys: customerProjectKeys, userAuth: null },
      async () => await niceBackendFetch("/api/v1/internal/api-keys", {
        accessType: "admin",
        method: "POST",
        body: {
          description: "server only",
          has_publishable_client_key: false,
          has_secret_server_key: true,
          has_super_secret_admin_key: false,
          expires_at_millis: Date.now() + ONE_DAY_MS,
        },
      }),
    );
    expect(serverOnlySet.status).toBe(200);
    const revokeServerOnly = await revokeAdminKey(customerProjectId, serverOnlySet.body.id);
    expect(revokeServerOnly.status).toBe(404);
    expect(revokeServerOnly.body.code).toBe("API_KEY_NOT_FOUND");
    expect((await fetchWithOnlyServerKey(customerProjectId, serverOnlySet.body.secret_server_key)).status).toBe(200);

    // The other project's set, addressed through this project's ID.
    const crossProjectRevoke = await revokeAdminKey(customerProjectId, otherProjectKey.body.key_set.id);
    expect(crossProjectRevoke.status).toBe(404);
    expect(crossProjectRevoke.body.code).toBe("API_KEY_NOT_FOUND");
    expect((await fetchWithOnlyAdminKey(otherProjectId, otherProjectKey.body.super_secret_admin_key)).status).toBe(200);
  });

  it("rejects an unknown project, a blank or over-long reason, and an expiry in the past", async ({ expect }) => {
    const { customerProjectId } = await createCustomerProjectAndSignInAsPlatformAdmin();

    const unknownProjectCreate = await createAdminKey(NONEXISTENT_UUID);
    expect(unknownProjectCreate.status).toBe(404);
    expect(unknownProjectCreate.body.code).toBe("PROJECT_NOT_FOUND");
    const unknownProjectList = await listAdminKeys(NONEXISTENT_UUID);
    expect(unknownProjectList.status).toBe(404);
    expect(unknownProjectList.body.code).toBe("PROJECT_NOT_FOUND");

    expect((await createAdminKey(customerProjectId, "   ")).status).toBe(400);
    expect((await createAdminKey(customerProjectId, "x".repeat(501))).status).toBe(400);

    const pastExpiry = await niceBackendFetch(BASE_PATH, {
      accessType: "client",
      method: "POST",
      body: { project_id: customerProjectId, reason: "testing", expires_at_millis: Date.now() - 1000 },
    });
    expect(pastExpiry.status).toBe(400);

    // None of the rejected attempts created a key.
    expect((await listAdminKeys(customerProjectId)).body.items).toHaveLength(1);
  });
});
