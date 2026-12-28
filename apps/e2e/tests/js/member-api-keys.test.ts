import { it } from "../helpers";
import { createApp } from "./js-helpers";

it("binds personal API keys to a single team and user across client and server operations", async ({ expect }) => {
  const { clientApp, serverApp } = await createApp({ config: { allowUserApiKeys: true, allowTeamApiKeys: true } });
  await clientApp.signUpWithCredential({ email: "member@example.com", password: "password", noVerificationCallback: true });
  const user = await clientApp.getUser({ or: "throw" });
  const serverUser = await serverApp.getUser(user.id);
  if (!serverUser) throw new Error("Missing server user");
  const team = await serverApp.createTeam({ displayName: "Engineering" });
  const other = await serverApp.createTeam({ displayName: "Design" });
  await team.addUser(user.id);
  await other.addUser(user.id);
  const scope = { memberTeamId: team.id };
  const personal = await user.createApiKey({ ...scope, description: "Deploy", expiresAt: null });
  const unscoped = await user.createApiKey({ description: "Account", expiresAt: null, memberTeamId: undefined });
  const shared = await team.createApiKey({ description: "Shared", expiresAt: null });
  expect(personal).toMatchObject({ type: "user", userId: user.id, ...scope });
  expect(await user.listApiKeys(scope)).toMatchObject([{ id: personal.id, ...scope, value: { lastFour: personal.value.slice(-4) } }]);
  expect(await user.listApiKeys()).toMatchObject([{ id: unscoped.id }]);
  expect(await user.listApiKeys({ memberTeamId: other.id })).toEqual([]);
  expect(await team.listApiKeys()).toMatchObject([{ id: shared.id }]);

  const check = (apiKey: string, teamId = team.id) => serverApp.checkMemberApiKey({ apiKey, teamId });
  expect(await check(personal.value)).toEqual({ userId: user.id, teamId: team.id });
  expect(await check(personal.value, other.id)).toBeNull();
  expect(await check(personal.value, "")).toBeNull();
  expect(await check(unscoped.value)).toBeNull();
  expect(await check(shared.value)).toBeNull();
  expect(await serverApp.getUser({ apiKey: personal.value })).toBeNull();
  expect(await serverApp.getTeam({ apiKey: personal.value })).toBeNull();
  expect((await serverApp.getUser({ apiKey: unscoped.value }))?.id).toBe(user.id);

  const listed = await serverUser.listApiKeys(scope);
  expect(listed).toMatchObject([{ id: personal.id, ...scope }]);
  await listed[0].revoke();
  expect(await check(personal.value)).toBeNull();
  expect((await user.listApiKeys(scope))[0].whyInvalid()).toBe("manually-revoked");
  const replacement = await serverUser.createApiKey({ ...scope, description: "Replacement", expiresAt: null });
  expect(await check(replacement.value)).toEqual({ userId: user.id, teamId: team.id });
  await team.removeUser(user.id);
  expect(await check(replacement.value)).toBeNull();
  await team.addUser(user.id);
  expect(await user.listApiKeys(scope)).toEqual([]);
  expect(await check(replacement.value)).toBeNull();
  expect((await serverApp.getUser({ apiKey: unscoped.value }))?.id).toBe(user.id);
}, { timeout: 40_000 });
