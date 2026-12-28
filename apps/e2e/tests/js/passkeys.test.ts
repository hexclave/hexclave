import { throwErr } from "@hexclave/shared/dist/utils/errors";
import { it } from "../helpers";
import { Auth, backendContext } from "../backend/backend-helpers";
import { createApp } from "./js-helpers";

it("lists, renames, and deletes passkeys on the client and server", async ({ expect }) => {
  const { clientApp, serverApp, apiKey, project } = await createApp({ config: { passkeyEnabled: true, credentialEnabled: true } });
  await clientApp.signUpWithCredential({ email: "passkeys@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  const serverUser = await serverApp.getUser(user.id) ?? throwErr("The user was just created, so it must exist");
  expect(await user.listPasskeys()).toEqual([]);

  // registerPasskey() needs a browser, so register them with a software authenticator instead
  const { accessToken, refreshToken } = await user.currentSession.getTokens();
  backendContext.set({
    projectKeys: { projectId: project.id, publishableClientKey: apiKey.publishableClientKey },
    userAuth: { accessToken: accessToken ?? undefined, refreshToken: refreshToken ?? undefined },
  });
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
