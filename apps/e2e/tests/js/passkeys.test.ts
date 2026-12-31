import type { CurrentUser } from "@hexclave/js";
import { throwErr } from "@hexclave/shared/dist/utils/errors";
import { it } from "../helpers";
import { Auth, backendContext } from "../backend/backend-helpers";
import { createApp } from "./js-helpers";

// registerPasskey() needs a browser, so passkeys are registered with a software authenticator on the user's session instead
async function useSessionInBackendHelpers({ apiKey, project }: Awaited<ReturnType<typeof createApp>>, user: CurrentUser) {
  const { accessToken, refreshToken } = await user.currentSession.getTokens();
  backendContext.set({
    projectKeys: { projectId: project.id, publishableClientKey: apiKey.publishableClientKey },
    userAuth: { accessToken: accessToken ?? undefined, refreshToken: refreshToken ?? undefined },
  });
}

it("lists, renames, and deletes passkeys on the client and server", async ({ expect }) => {
  const app = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  const { clientApp, serverApp } = app;
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  const serverUser = await serverApp.getUser(user.id) ?? throwErr("The user was just created, so it must exist");
  expect(await user.listPasskeys()).toEqual([]);

  await useSessionInBackendHelpers(app, user);
  expect((await Auth.Passkey.createAuthenticator({ synced: true }).register()).status).toBe(200);
  expect((await Auth.Passkey.createAuthenticator({ synced: false }).register()).status).toBe(200);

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
  const app = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  const { clientApp } = app;
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  await useSessionInBackendHelpers(app, user);
  expect((await Auth.Passkey.createAuthenticator().register()).status).toBe(200);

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
  const app = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  const { clientApp } = app;
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  await useSessionInBackendHelpers(app, user);
  expect((await Auth.Passkey.createAuthenticator().register()).status).toBe(200);
  expect((await Auth.Passkey.createAuthenticator().register()).status).toBe(200);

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
