/* cSpell:disable */

import { it } from "../../../../../../helpers";
import { Auth, bumpEmailAddress, niceBackendFetch, Project } from "../../../../../backend-helpers";


it("should allow initiating passkey registration", async ({ expect }) => {
  await Project.createAndSwitch({ config: { passkey_enabled: true } });
  await Auth.Password.signUpWithEmail();
  await Auth.Passkey.initiateRegistration();
});


it("should successfully register a passkey", async ({ expect }) => {
  await Project.createAndSwitch({ config: { passkey_enabled: true } });
  await Auth.Password.signUpWithEmail();
  await Auth.Passkey.register();
});


it("should not let you register a passkey if passkey auth is not enabled", async ({ expect }) => {
  await Project.createAndSwitch({ config: { passkey_enabled: false, magic_link_enabled: true } });
  const signUpRes = await Auth.Otp.signIn();

  const response = await niceBackendFetch("/api/v1/auth/passkey/initiate-passkey-registration", {
    method: "POST",
    accessType: "client",
    body: {},
  });

  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": {
        "code": "PASSKEY_AUTHENTICATION_NOT_ENABLED",
        "error": "Passkey authentication is not enabled for this project.",
      },
      "headers": Headers {
        "x-stack-known-error": "PASSKEY_AUTHENTICATION_NOT_ENABLED",
        <some fields may have been hidden>,
      },
    }
  `);
});


it("should let a user register multiple passkeys and sign in with each of them", async ({ expect }) => {
  await Project.createAndSwitch({ config: { passkey_enabled: true } });
  const { userId } = await Auth.Password.signUpWithEmail();
  const authenticators = [Auth.Passkey.createAuthenticator(), Auth.Passkey.createAuthenticator()];
  for (const authenticator of authenticators) {
    expect((await authenticator.register()).status).toBe(200);
  }

  const initiateResponse = await niceBackendFetch("/api/v1/auth/passkey/initiate-passkey-registration", {
    method: "POST",
    accessType: "client",
    body: {},
  });
  expect(initiateResponse.body.options_json.excludeCredentials.map((c: { id: string }) => c.id).sort())
    .toEqual(authenticators.map((a) => a.credentialId).sort());

  await Auth.signOut();
  for (const authenticator of authenticators) {
    expect(await authenticator.signIn()).toMatchObject({ status: 200, body: { user_id: userId } });
  }
});


it("should not let anyone register an already registered passkey", async ({ expect }) => {
  await Project.createAndSwitch({ config: { passkey_enabled: true } });
  const { userId } = await Auth.Password.signUpWithEmail();
  const authenticator = Auth.Passkey.createAuthenticator();
  expect((await authenticator.register()).status).toBe(200);

  const response = await authenticator.register();
  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": {
        "code": "PASSKEY_REGISTRATION_FAILED",
        "error": "This passkey is already registered",
      },
      "headers": Headers {
        "x-stack-known-error": "PASSKEY_REGISTRATION_FAILED",
        <some fields may have been hidden>,
      },
    }
  `);

  await bumpEmailAddress();
  await Auth.Password.signUpWithEmail();
  expect((await authenticator.register()).body.code).toBe("PASSKEY_REGISTRATION_FAILED");
  expect(await authenticator.signIn()).toMatchObject({ status: 200, body: { user_id: userId } });
});


it("should only register a passkey once if it is submitted concurrently", async ({ expect }) => {
  await Project.createAndSwitch({ config: { passkey_enabled: true } });
  await Auth.Password.signUpWithEmail();
  const authenticator = Auth.Passkey.createAuthenticator();

  const responses = await Promise.all([authenticator.register(), authenticator.register(), authenticator.register()]);
  expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
  expect(responses.filter((response) => response.body.code === "PASSKEY_REGISTRATION_FAILED")).toHaveLength(2);

  const listResponse = await niceBackendFetch("/api/v1/passkeys?user_id=me", { accessType: "client" });
  expect(listResponse.body.items).toHaveLength(1);
});
