import { expect } from "vitest";
import { it } from "../../../../helpers";
import { Auth, bumpEmailAddress, niceBackendFetch, Project } from "../../../backend-helpers";

async function listPasskeys(userId = "me", accessType: "client" | "server" = "client") {
  return await niceBackendFetch(`/api/v1/passkeys?user_id=${userId}`, { accessType });
}

async function deletePasskey(userId: string, passkeyId: string, accessType: "client" | "server" = "client") {
  return await niceBackendFetch(`/api/v1/passkeys/${userId}/${passkeyId}`, { method: "DELETE", accessType });
}

async function updatePasskey(userId: string, passkeyId: string, body: unknown, accessType: "client" | "server" = "client") {
  return await niceBackendFetch(`/api/v1/passkeys/${userId}/${passkeyId}`, { method: "PATCH", accessType, body });
}

async function signUpWithTwoPasskeys() {
  await Project.createAndSwitch({ config: { passkey_enabled: true, magic_link_enabled: true } });
  const { userId } = await Auth.Password.signUpWithEmail();
  const synced = Auth.Passkey.createAuthenticator({ synced: true });
  const deviceBound = Auth.Passkey.createAuthenticator({ synced: false });
  expect((await synced.register()).status).toBe(200);
  expect((await deviceBound.register()).status).toBe(200);
  return { userId, synced, deviceBound };
}

it("should list the current user's passkeys", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const response = await listPasskeys();
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    is_paginated: false,
    items: [
      { id: expect.any(String), user_id: userId, display_name: null, created_at_millis: expect.any(Number), is_synced: true },
      { id: expect.any(String), user_id: userId, display_name: null, created_at_millis: expect.any(Number), is_synced: false },
    ],
  });
});

it("should rename a single passkey", async ({ expect }) => {
  const { synced } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;

  const renamed = { ...items[0], display_name: "Work laptop" };
  expect(await updatePasskey("me", items[0].id, { display_name: "Work laptop" })).toMatchObject({ status: 200, body: renamed });
  expect((await listPasskeys()).body.items).toEqual([renamed, items[1]]);

  // Omitted values are left as is
  expect((await updatePasskey("me", items[0].id, {})).body).toEqual(renamed);
  expect((await synced.signIn()).status).toBe(200);

  expect((await updatePasskey("me", items[0].id, { display_name: null })).body).toEqual(items[0]);
});

it("should reject invalid passkey names", async ({ expect }) => {
  await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;
  for (const displayName of ["", "   ", "a".repeat(257)]) {
    expect(await updatePasskey("me", items[0].id, { display_name: displayName })).toMatchObject({ status: 400, body: { code: "SCHEMA_ERROR" } });
  }
  expect((await updatePasskey("me", items[0].id, { display_name: "a".repeat(256) })).status).toBe(200);
});

it("should delete a single passkey without affecting the others", async ({ expect }) => {
  const { userId, synced, deviceBound } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;

  expect((await deletePasskey("me", items[0].id)).status).toBe(200);
  expect((await listPasskeys()).body.items).toEqual([items[1]]);
  expect((await deletePasskey("me", items[0].id)).status).toBe(404);

  expect((await synced.signIn()).body.code).toBe("PASSKEY_AUTHENTICATION_FAILED");
  expect(await deviceBound.signIn()).toMatchObject({ status: 200, body: { user_id: userId } });

  expect((await deletePasskey("me", items[1].id)).status).toBe(200);
  const me = await niceBackendFetch("/api/v1/users/me", { accessType: "client" });
  expect(me.body.passkey_auth_enabled).toBe(false);
});

it("should not let clients delete the last sign-in method", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;
  const removePassword = await niceBackendFetch(`/api/v1/users/${userId}`, {
    method: "PATCH",
    accessType: "server",
    body: { password: null, primary_email_auth_enabled: false, otp_auth_enabled: false },
  });
  expect(removePassword.status).toBe(200);

  // Even if both passkeys are deleted at the same time, one of them has to remain
  const responses = await Promise.all([deletePasskey("me", items[0].id), deletePasskey("me", items[1].id)]);
  expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
  expect(responses.filter((response) => response.status === 400)).toHaveLength(1);

  const remaining = (await listPasskeys()).body.items;
  expect(remaining).toHaveLength(1);
  expect(await deletePasskey("me", remaining[0].id)).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": "You cannot delete this passkey as it is currently your only sign-in method.",
      "headers": Headers { <some fields may have been hidden> },
    }
  `);
  expect((await listPasskeys()).body.items).toEqual(remaining);

  expect((await deletePasskey(userId, remaining[0].id, "server")).status).toBe(200);
  expect((await listPasskeys(userId, "server")).body.items).toEqual([]);
});

it("should not count passwords and OTPs without a usable sign-in email as remaining sign-in methods", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;
  const updateUser = async (body: unknown) => {
    const response = await niceBackendFetch(`/api/v1/users/${userId}`, { method: "PATCH", accessType: "server", body });
    expect(response).toMatchObject({ status: 200 });
  };
  expect((await deletePasskey("me", items[0].id)).status).toBe(200);

  await updateUser({ primary_email_auth_enabled: false, otp_auth_enabled: true });
  expect((await deletePasskey("me", items[1].id)).status).toBe(400);

  // OTPs also require the sign-in email to be verified
  await updateUser({ password: null, primary_email_auth_enabled: true, primary_email_verified: false });
  expect((await deletePasskey("me", items[1].id)).status).toBe(400);

  await updateUser({ primary_email_verified: true });
  expect((await deletePasskey("me", items[1].id)).status).toBe(200);
});

it("should not count sign-in methods that the project disabled as remaining sign-in methods", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;
  const updateUser = async (body: unknown) => {
    const response = await niceBackendFetch(`/api/v1/users/${userId}`, { method: "PATCH", accessType: "server", body });
    expect(response).toMatchObject({ status: 200 });
  };
  expect((await deletePasskey("me", items[0].id)).status).toBe(200);

  await Project.updateConfig({ "auth.password.allowSignIn": false });
  expect((await deletePasskey("me", items[1].id)).status).toBe(400);

  await updateUser({ primary_email_verified: true, otp_auth_enabled: true });
  await Project.updateConfig({ "auth.otp.allowSignIn": false });
  expect((await deletePasskey("me", items[1].id)).status).toBe(400);

  const spotify = { type: "spotify", isShared: true, allowSignIn: true, allowConnectedAccounts: true };
  await Project.updateConfig({ "auth.oauth.providers.spotify": spotify });
  const linkSpotify = await niceBackendFetch("/api/v1/oauth-providers", {
    method: "POST",
    accessType: "server",
    body: {
      user_id: userId,
      provider_config_id: "spotify",
      account_id: "spotify-account",
      email: "spotify@example.com",
      allow_sign_in: true,
      allow_connected_accounts: true,
    },
  });
  expect(linkSpotify.status).toBe(201);
  await Project.updateConfig({ "auth.oauth.providers.spotify": { ...spotify, allowSignIn: false } });
  expect((await deletePasskey("me", items[1].id)).status).toBe(400);
  await Project.updateConfig({ "auth.oauth.providers.spotify": null });
  expect((await deletePasskey("me", items[1].id)).status).toBe(400);
  expect((await listPasskeys()).body.items).toEqual([items[1]]);

  await Project.updateConfig({ "auth.oauth.providers.spotify": spotify });
  expect((await deletePasskey("me", items[1].id)).status).toBe(200);
});

it("should delete all passkeys when passkey auth is disabled for the user", async ({ expect }) => {
  await signUpWithTwoPasskeys();
  const response = await niceBackendFetch("/api/v1/users/me", {
    method: "PATCH",
    accessType: "client",
    body: { passkey_auth_enabled: false },
  });
  expect(response).toMatchObject({ status: 200, body: { passkey_auth_enabled: false } });
  expect((await listPasskeys()).body.items).toEqual([]);
});

it("should not let clients access another user's passkeys", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys()).body;

  await bumpEmailAddress();
  await Auth.Password.signUpWithEmail();
  expect((await listPasskeys(userId)).status).toBe(403);
  expect((await updatePasskey(userId, items[0].id, { display_name: "Stolen" })).status).toBe(403);
  expect((await updatePasskey("me", items[0].id, { display_name: "Stolen" })).status).toBe(404);
  expect((await deletePasskey(userId, items[0].id)).status).toBe(403);
  expect((await deletePasskey("me", items[0].id)).status).toBe(404);
  expect((await listPasskeys(userId, "server")).body.items).toEqual(items);
});

it("should let servers manage any user's passkeys", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys(userId, "server")).body;
  expect(items).toHaveLength(2);
  expect((await updatePasskey(userId, items[1].id, { display_name: "Backup key" }, "server")).status).toBe(200);
  expect((await deletePasskey(userId, items[0].id, "server")).status).toBe(200);
  expect((await listPasskeys(userId, "server")).body.items).toEqual([{ ...items[1], display_name: "Backup key" }]);
  expect((await updatePasskey(userId, crypto.randomUUID(), { display_name: "Missing" }, "server")).status).toBe(404);
  expect((await deletePasskey(userId, crypto.randomUUID(), "server")).status).toBe(404);
  expect((await listPasskeys(crypto.randomUUID(), "server")).body.code).toBe("USER_NOT_FOUND");
});
