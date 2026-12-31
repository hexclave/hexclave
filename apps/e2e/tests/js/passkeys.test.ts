import { hexclaveAppInternalsSymbol } from "@hexclave/js";
import { throwErr } from "@hexclave/shared/dist/utils/errors";
import { it } from "../helpers";
import { Auth } from "../backend/backend-helpers";
import { createApp } from "./js-helpers";

// registerPasskey() needs a browser, so passkeys are registered with a software authenticator instead. The requests still
// go through the SDK, so that these tests also work when only the fallback backend is running
async function registerPasskey(
  clientApp: Awaited<ReturnType<typeof createApp>>["clientApp"],
  options?: Parameters<typeof Auth.Passkey.createAuthenticator>[0],
) {
  const post = async (path: string, body: unknown) => {
    const response = await clientApp[hexclaveAppInternalsSymbol].sendRequest(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return await response.json();
  };
  const { options_json: optionsJson, code } = await post("/auth/passkey/initiate-passkey-registration", {});
  await post("/auth/passkey/register", {
    credential: Auth.Passkey.createAuthenticator(options).createCredential(optionsJson.challenge),
    code,
  });
}

it("lists, renames, and deletes passkeys on the client and server", async ({ expect }) => {
  const { clientApp, serverApp } = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  const serverUser = await serverApp.getUser(user.id) ?? throwErr("The user was just created, so it must exist");
  expect(await user.listPasskeys()).toEqual([]);

  await registerPasskey(clientApp, { synced: true });
  await registerPasskey(clientApp, { synced: false });

  const passkeys = await user.listPasskeys();
  expect(passkeys).toMatchObject([
    { userId: user.id, displayName: null, createdAt: expect.any(Date), isSynced: true },
    { userId: user.id, displayName: null, createdAt: expect.any(Date), isSynced: false },
  ]);
  await passkeys[0].delete();
  await passkeys[1].update({ displayName: "Security key" });
  expect(await user.listPasskeys()).toMatchObject([{ id: passkeys[1].id, displayName: "Security key" }]);

  const serverPasskeys = await serverUser.listPasskeys();
  expect(serverPasskeys).toMatchObject([{ id: passkeys[1].id, displayName: "Security key" }]);
  await serverPasskeys[0].update({ displayName: null });
  expect(await serverUser.listPasskeys()).toMatchObject([{ displayName: null }]);
  await serverPasskeys[0].delete();
  expect(await user.listPasskeys()).toEqual([]);
});

it("clears mounted passkey lists when disabling passkey auth", async ({ expect }) => {
  const { clientApp } = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  await registerPasskey(clientApp);

  // Subscribe to the cache like a mounted usePasskeys() does, as caches without subscribers don't refresh
  const cache = Reflect.get(clientApp, "_currentUserPasskeysCache");
  const { unsubscribe } = cache.onStateChange([user._internalSession], () => {});
  try {
    expect(await user.listPasskeys()).toHaveLength(1);
    await user.update({ passkeyAuthEnabled: false });
    expect(cache.getIfCached([user._internalSession])).toMatchObject({ status: "ok", data: { status: "ok", data: [] } });
  } finally {
    unsubscribe();
  }
});

it("does not keep outdated passkey lists cached after mutations", async ({ expect }) => {
  const { clientApp } = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  await registerPasskey(clientApp);
  await registerPasskey(clientApp);

  // Nothing is subscribed here, so a usePasskeys() that mounts after the mutation would read whatever is still cached
  const cache = Reflect.get(clientApp, "_currentUserPasskeysCache");
  const mutations = [
    async () => await (await user.listPasskeys())[0].update({ displayName: "Work laptop" }),
    async () => await (await user.listPasskeys())[0].delete(),
    async () => {
      const [passkey] = await user.listPasskeys();
      await user.update({ passkeyAuthEnabled: false });
      expect(cache.getIfCached([user._internalSession]).status).toBe("pending");
      await user.listPasskeys();
      // The passkey is already gone, but failed deletions also have to reload the list
      await expect(passkey.delete()).rejects.toThrow();
    },
  ];
  for (const mutate of mutations) {
    await user.listPasskeys();
    expect(cache.getIfCached([user._internalSession]).status).toBe("ok");
    await mutate();
    expect(cache.getIfCached([user._internalSession]).status).toBe("pending");
  }
});
