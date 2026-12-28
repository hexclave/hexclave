import { encodeBase64 } from "@hexclave/shared/dist/utils/bytes";
import { generateSecureRandomString } from "@hexclave/shared/dist/utils/crypto";
import { generateTOTP } from "@oslojs/otp";
import { it } from "../../../../../../helpers";
import { Auth, backendContext, niceBackendFetch } from "../../../../../backend-helpers";

it("should sign in users with MFA enabled", async ({ expect }) => {
  const passwordRes = await Auth.Password.signUpWithEmail();
  const { totpSecret } = await Auth.Mfa.setupTotpMfa();
  await Auth.signOut();
  const signInRes = await niceBackendFetch("/api/v1/auth/password/sign-in", {
    method: "POST",
    accessType: "client",
    body: {
      email: backendContext.value.mailbox.emailAddress,
      password: passwordRes.password,
    },
  });
  expect(signInRes).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": {
        "code": "MULTI_FACTOR_AUTHENTICATION_REQUIRED",
        "details": { "attempt_code": <stripped field 'attempt_code'> },
        "error": "Multi-factor authentication is required for this user.",
      },
      "headers": Headers {
        "x-stack-known-error": "MULTI_FACTOR_AUTHENTICATION_REQUIRED",
        <some fields may have been hidden>,
      },
    }
  `);
  const totp = generateTOTP(totpSecret, 30, 6);
  const response = await niceBackendFetch("/api/v1/auth/mfa/sign-in", {
    accessType: "client",
    method: "POST",
    body: {
      code: signInRes.body.details.attempt_code,
      type: "totp",
      totp,
    },
  });
  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 200,
      "body": {
        "access_token": <stripped field 'access_token'>,
        "is_new_user": false,
        "refresh_token": <stripped field 'refresh_token'>,
        "user_id": "<stripped UUID>",
      },
      "headers": Headers { <some fields may have been hidden> },
    }
  `);
  backendContext.set({
    userAuth: {
      accessToken: response.body.access_token,
      refreshToken: response.body.refresh_token,
    },
  });
  await Auth.expectToBeSignedIn();
}, {
  // the TOTP code may expire right as we try to use it
  // for this rare case, retry the test once
  retry: 1,
});

it("should require MFA for users that were created with a TOTP secret", async ({ expect }) => {
  const email = backendContext.value.mailbox.emailAddress;
  const password = generateSecureRandomString();
  const totpSecret = crypto.getRandomValues(new Uint8Array(20));
  const createResponse = await niceBackendFetch("/api/v1/users", {
    method: "POST",
    accessType: "server",
    body: {
      primary_email: email,
      primary_email_verified: true,
      primary_email_auth_enabled: true,
      password,
      totp_secret_base64: encodeBase64(totpSecret),
    },
  });
  expect(createResponse.status).toBe(201);
  expect(createResponse.body.requires_totp_mfa).toBe(true);

  const signInRes = await niceBackendFetch("/api/v1/auth/password/sign-in", {
    method: "POST",
    accessType: "client",
    body: { email, password },
  });
  expect(signInRes).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": {
        "code": "MULTI_FACTOR_AUTHENTICATION_REQUIRED",
        "details": { "attempt_code": <stripped field 'attempt_code'> },
        "error": "Multi-factor authentication is required for this user.",
      },
      "headers": Headers {
        "x-stack-known-error": "MULTI_FACTOR_AUTHENTICATION_REQUIRED",
        <some fields may have been hidden>,
      },
    }
  `);

  // The secret passed at creation is the one that completes the sign-in
  const mfaResponse = await niceBackendFetch("/api/v1/auth/mfa/sign-in", {
    accessType: "client",
    method: "POST",
    body: {
      code: signInRes.body.details.attempt_code,
      type: "totp",
      totp: generateTOTP(totpSecret, 30, 6),
    },
  });
  expect(mfaResponse.status).toBe(200);
  expect(mfaResponse.body.user_id).toBe(createResponse.body.id);
}, {
  // the TOTP code may expire right as we try to use it
  // for this rare case, retry the test once
  retry: 1,
});

it("should not require MFA for users that were created without a TOTP secret", async ({ expect }) => {
  for (const body of [{}, { totp_secret_base64: null }]) {
    const createResponse = await niceBackendFetch("/api/v1/users", {
      method: "POST",
      accessType: "server",
      body,
    });
    expect(createResponse.status).toBe(201);
    expect(createResponse.body.requires_totp_mfa).toBe(false);
  }
});

it("should reject invalid attempt codes", async ({ expect }) => {
  const passwordRes = await Auth.Password.signUpWithEmail();
  const { totpSecret } = await Auth.Mfa.setupTotpMfa();
  await Auth.signOut();
  const totp = generateTOTP(totpSecret, 30, 6);
  const response = await niceBackendFetch("/api/v1/auth/mfa/sign-in", {
    accessType: "client",
    method: "POST",
    body: {
      code: "invalid-attempt-code-123123123123123123123123",
      type: "totp",
      totp,
    },
  });
  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 404,
      "body": {
        "code": "VERIFICATION_CODE_NOT_FOUND",
        "error": "The verification code does not exist for this project.",
      },
      "headers": Headers {
        "x-stack-known-error": "VERIFICATION_CODE_NOT_FOUND",
        <some fields may have been hidden>,
      },
    }
  `);
});


it("should reject invalid totp codes", async ({ expect }) => {
  const passwordRes = await Auth.Password.signUpWithEmail();
  const { totpSecret } = await Auth.Mfa.setupTotpMfa();
  await Auth.signOut();
  const signInRes = await niceBackendFetch("/api/v1/auth/password/sign-in", {
    method: "POST",
    accessType: "client",
    body: {
      email: backendContext.value.mailbox.emailAddress,
      password: passwordRes.password,
    },
  });
  expect(signInRes).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": {
        "code": "MULTI_FACTOR_AUTHENTICATION_REQUIRED",
        "details": { "attempt_code": <stripped field 'attempt_code'> },
        "error": "Multi-factor authentication is required for this user.",
      },
      "headers": Headers {
        "x-stack-known-error": "MULTI_FACTOR_AUTHENTICATION_REQUIRED",
        <some fields may have been hidden>,
      },
    }
  `);
  const response = await niceBackendFetch("/api/v1/auth/mfa/sign-in", {
    accessType: "client",
    method: "POST",
    body: {
      code: signInRes.body.details.attempt_code,
      type: "totp",
      totp: "never-valid-totp",
    },
  });
  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": {
        "code": "INVALID_TOTP_CODE",
        "error": "The TOTP code is invalid. Please try again.",
      },
      "headers": Headers {
        "x-stack-known-error": "INVALID_TOTP_CODE",
        <some fields may have been hidden>,
      },
    }
  `);
});

it("does not reset the TOTP budget when a new challenge is issued", async ({ expect }) => {
  const { password } = await Auth.Password.signUpWithEmail();
  const { totpSecret } = await Auth.Mfa.setupTotpMfa();
  await Auth.signOut();
  const challenge = async () => {
    const response = await niceBackendFetch("/api/v1/auth/password/sign-in", {
      method: "POST", accessType: "client", body: { email: backendContext.value.mailbox.emailAddress, password },
    });
    expect(response.body.code).toBe("MULTI_FACTOR_AUTHENTICATION_REQUIRED");
    return response.body.details.attempt_code;
  };
  const verify = (code: string, totp: string) => niceBackendFetch("/api/v1/auth/mfa/sign-in", {
    method: "POST", accessType: "client", body: { code, type: "totp", totp },
  });
  const first = await challenge();
  const guesses = await Promise.all(Array.from({ length: 10 }, () => verify(first, "never-valid-totp")));
  for (const guess of guesses) {
    expect(guess.body.code).toBe("INVALID_TOTP_CODE");
  }
  const fresh = await challenge();
  // Rejected requests must not exhaust the challenge's own 20 attempts.
  const blocked = await Promise.all(Array.from({ length: 20 }, () => verify(fresh, "never-valid-totp")));
  for (const response of blocked) {
    expect(response.status).toBe(429);
  }
  expect(await verify(fresh, generateTOTP(totpSecret, 30, 6))).toMatchObject({
    status: 429, body: { code: "AUTH_RATE_LIMIT_EXCEEDED" },
  });
});
