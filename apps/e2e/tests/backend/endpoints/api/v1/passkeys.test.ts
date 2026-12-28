import { expect } from "vitest";
import { it } from "../../../../helpers";
import { Auth, bumpEmailAddress, niceBackendFetch, Project } from "../../../backend-helpers";

async function listPasskeys(userId = "me", accessType: "client" | "server" = "client") {
  return await niceBackendFetch(`/api/v1/passkeys?user_id=${userId}`, { accessType });
}

async function deletePasskey(userId: string, passkeyId: string, accessType: "client" | "server" = "client") {
  return await niceBackendFetch(`/api/v1/passkeys/${userId}/${passkeyId}`, { method: "DELETE", accessType });
}

async function signUpWithTwoPasskeys() {
  await Project.createAndSwitch({ config: { passkey_enabled: true } });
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
      { id: expect.any(String), user_id: userId, created_at_millis: expect.any(Number), is_synced: true },
      { id: expect.any(String), user_id: userId, created_at_millis: expect.any(Number), is_synced: false },
    ],
  });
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
  expect((await deletePasskey(userId, items[0].id)).status).toBe(403);
  expect((await deletePasskey("me", items[0].id)).status).toBe(404);
  expect((await listPasskeys(userId, "server")).body.items).toEqual(items);
});

it("should let servers manage any user's passkeys", async ({ expect }) => {
  const { userId } = await signUpWithTwoPasskeys();
  const { items } = (await listPasskeys(userId, "server")).body;
  expect(items).toHaveLength(2);
  expect((await deletePasskey(userId, items[0].id, "server")).status).toBe(200);
  expect((await listPasskeys(userId, "server")).body.items).toEqual([items[1]]);
  expect((await deletePasskey(userId, crypto.randomUUID(), "server")).status).toBe(404);
  expect((await listPasskeys(crypto.randomUUID(), "server")).body.code).toBe("USER_NOT_FOUND");
});
