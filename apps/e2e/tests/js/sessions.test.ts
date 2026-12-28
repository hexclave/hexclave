import { it } from "../helpers";
import { createApp } from "./js-helpers";

it("lets the server list a user's sessions and revoke only the chosen one", async ({ expect }) => {
  const { serverApp } = await createApp();
  const user = await serverApp.createUser({ primaryEmail: "sessions@example.com" });
  await user.createSession({});
  await user.createSession({});

  const sessions = await user.getActiveSessions();
  expect(sessions).toHaveLength(2);
  await user.revokeSession(sessions[0].id);

  expect((await user.getActiveSessions()).map((session) => session.id)).toEqual([sessions[1].id]);
});

it("rejects revoking a session that doesn't exist", async ({ expect }) => {
  const { serverApp } = await createApp();
  const user = await serverApp.createUser({ primaryEmail: "sessions@example.com" });
  await expect(user.revokeSession(crypto.randomUUID())).rejects.toThrow("Session not found");
});
