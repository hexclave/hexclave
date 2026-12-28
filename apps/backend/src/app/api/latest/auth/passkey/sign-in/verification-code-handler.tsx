import { validateRedirectUrl } from "@/lib/redirect-urls";
import { logSignInAttemptInBackground } from "@/lib/compliance-events";
import { createAuthTokens } from "@/lib/tokens";
import { getPrismaClientForTenancy } from "@/prisma-client";
import { createVerificationCodeHandler } from "@/route-handlers/verification-code-handler";
import { VerificationCodeType } from "@/generated/prisma/client";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { KnownErrors } from "@hexclave/shared";
import { signInResponseSchema, yupMixed, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";
import { AuthenticationResponseJSON } from "@hexclave/shared/dist/utils/passkey";
import { createMfaRequiredError } from "../../mfa/sign-in/verification-code-handler";

export const passkeySignInVerificationCodeHandler = createVerificationCodeHandler({
  metadata: {
    post: {
      summary: "Sign in with a passkey",
      description: "Sign in with a passkey",
      tags: ["Passkey"],
      hidden: true,
    }
  },
  type: VerificationCodeType.PASSKEY_AUTHENTICATION_CHALLENGE,
  requestBody: yupObject({
    authentication_response: yupMixed<AuthenticationResponseJSON>().defined(),
    code: yupString().defined(),
  }),
  data: yupObject({
    challenge: yupString().defined()
  }),
  method: yupObject({}),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: signInResponseSchema.defined(),
  }),
  async send() {
    throw new HexclaveAssertionError("send() called on a Passkey sign in verification code handler");
  },
  async handler(tenancy, _, { challenge }, { authentication_response }, _user, apiUrl) {

    if (!tenancy.config.auth.passkey.allowSignIn) {
      throw new KnownErrors.PasskeyAuthenticationNotEnabled();
    }


    const credentialId = authentication_response.id;

    const prisma = await getPrismaClientForTenancy(tenancy);
    // Get passkey from DB with userHandle
    const passkey = await prisma.passkeyAuthMethod.findFirst({
      where: {
        credentialId,
        tenancyId: tenancy.id,
      },
      include: {
        projectUser: true,
      },
    });


    if (!passkey) {
      logSignInAttemptInBackground(tenancy, {
        outcome: "failed",
        method: "passkey",
        failureReason: "passkey_not_found",
      });
      throw new KnownErrors.PasskeyAuthenticationFailed("Passkey not found");
    }

    // HACK: we validate origin and rpid outside of simpleauth, this should be replaced once we have a primary authentication domain
    const clientDataJSON = decodeClientDataJSON(authentication_response.response.clientDataJSON);
    const { origin } = clientDataJSON;

    if (!validateRedirectUrl(origin, tenancy)) {
      logSignInAttemptInBackground(tenancy, {
        outcome: "failed",
        method: "passkey",
        failureReason: "invalid_origin",
        userId: passkey.projectUserId,
      });
      throw new KnownErrors.PasskeyAuthenticationFailed("Passkey authentication failed because the origin is not allowed");
    }

    const parsedOrigin = new URL(origin);
    const expectedRPID = parsedOrigin.hostname;
    const expectedOrigin = origin;

    let authVerify;
    authVerify = await verifyAuthenticationResponse({
      response: authentication_response,
      expectedChallenge: challenge,
      expectedOrigin,
      expectedRPID,
      credential: {
        id: passkey.userHandle,
        publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64')),
        counter: passkey.counter,
      },
      requireUserVerification: false,
    });


    if (!authVerify.verified) {
      logSignInAttemptInBackground(tenancy, {
        outcome: "failed",
        method: "passkey",
        failureReason: "signature_verification_failed",
        userId: passkey.projectUserId,
      });
      throw new KnownErrors.PasskeyAuthenticationFailed("The signature of the authentication response could not be verified with the stored public key tied to this credential ID");
    }
    const authenticationInfo = authVerify.authenticationInfo;

    // Update counter
    await prisma.passkeyAuthMethod.update({
      where: {
        tenancyId_authMethodId: {
          tenancyId: tenancy.id,
          authMethodId: passkey.authMethodId,
        }
      },
      data: {
        counter: authenticationInfo.newCounter,
      },
    });

    const user = passkey.projectUser;

    // A passkey is only multi-factor if the authenticator verified the user (biometrics or PIN). We request user
    // verification as "preferred", so eg. a security key without a PIN can still sign in but has to provide a TOTP.
    const isPasskeyMfa = tenancy.config.auth.passkey.countsAsMfa && authenticationInfo.userVerified;

    if (user.requiresTotpMfa && !isPasskeyMfa) {
      throw await createMfaRequiredError({
        project: tenancy.project,
        branchId: tenancy.branchId,
        isNewUser: false,
        userId: user.projectUserId,
        method: "passkey",
      });
    }

    const { refreshToken, accessToken } = await createAuthTokens({
      tenancy,
      projectUserId: user.projectUserId,
      apiUrl,
    });
    logSignInAttemptInBackground(tenancy, {
      outcome: "success",
      method: "passkey",
      userId: user.projectUserId,
    });

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        refresh_token: refreshToken,
        access_token: accessToken,
        is_new_user: false,
        user_id: user.projectUserId,
      },
    };
  },
});
