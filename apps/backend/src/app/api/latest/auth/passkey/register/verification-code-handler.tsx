import { validateRedirectUrl } from "@/lib/redirect-urls";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { createVerificationCodeHandler } from "@/route-handlers/verification-code-handler";
import { VerificationCodeType } from "@/generated/prisma/client";
import { verifyRegistrationResponse } from "@simplewebauthn/server";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { KnownErrors } from "@hexclave/shared";
import { yupMixed, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";
import { RegistrationResponseJSON } from "@hexclave/shared/dist/utils/passkey";

export const registerVerificationCodeHandler = createVerificationCodeHandler({
  metadata: {
    post: {
      summary: "Register a new passkey",
      description: "Add a passkey to the current user",
      tags: ["Passkey"],
      hidden: true,
    }
  },
  type: VerificationCodeType.PASSKEY_REGISTRATION_CHALLENGE,
  requestBody: yupObject({
    credential: yupMixed<RegistrationResponseJSON>().defined(),
    code: yupString().defined(),
  }),
  data: yupObject({
    challenge: yupString().defined(),
    userHandle: yupString().defined(),
  }),
  method: yupObject({
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      user_handle: yupString().defined(),
    }),
  }),
  async send() {
    throw new HexclaveAssertionError("send() called on a Passkey registration verification code handler");
  },
  async handler(tenancy, _, { challenge }, { credential }, user) {
    if (!tenancy.config.auth.passkey.allowSignIn) {
      throw new KnownErrors.PasskeyAuthenticationNotEnabled();
    }

    if (!user) {
      throw new HexclaveAssertionError("User not found", {
        tenancyId: tenancy.id,
      });
    }

    // HACK: we validate origin and rpid outside of simpleauth, this should be replaced once we have a primary authentication domain
    const clientDataJSON = decodeClientDataJSON(credential.response.clientDataJSON);
    const { origin } = clientDataJSON;

    if (!validateRedirectUrl(origin, tenancy)) {
      throw new KnownErrors.PasskeyRegistrationFailed("Passkey registration failed because the origin is not allowed");
    }

    const parsedOrigin = new URL(origin);
    const expectedRPID = parsedOrigin.hostname;
    const expectedOrigin = origin;


    let verification;
    verification = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: challenge,
      expectedOrigin,
      expectedRPID,
      expectedType: "webauthn.create",
      // we don't need user verification for most websites, in the future this might be an option. See https://simplewebauthn.dev/docs/advanced/passkeys#verifyregistrationresponse
      requireUserVerification: false,
    });


    if (!verification.verified) {
      throw new KnownErrors.PasskeyRegistrationFailed("Passkey registration failed because the verification response is invalid");
    }

    const registrationInfo = verification.registrationInfo;
    const credentialId = registrationInfo.credential.id;
    const prisma = await getPrismaClientForTenancy(tenancy);

    await retryTransaction(prisma, async (tx) => {
      // Sign-in looks up the user by credential ID, so it must not be registered twice, not even by different users.
      // The transaction is serializable so that this also holds for concurrent registrations. We can't rely on a unique
      // index instead, as we used to not check for duplicates, so existing rows may violate it.
      const existingPasskey = await tx.passkeyAuthMethod.findFirst({
        where: {
          tenancyId: tenancy.id,
          credentialId,
        },
      });
      if (existingPasskey != null) {
        throw new KnownErrors.PasskeyRegistrationFailed("This passkey is already registered");
      }

      await tx.authMethod.create({
        data: {
          tenancyId: tenancy.id,
          projectUserId: user.id,
          passkeyAuthMethod: {
            create: {
              publicKey: Buffer.from(registrationInfo.credential.publicKey).toString('base64url'),
              projectUserId: user.id,
              userHandle: credentialId,
              credentialId,
              transports: registrationInfo.credential.transports,
              credentialDeviceType: registrationInfo.credentialDeviceType,
              counter: registrationInfo.credential.counter,
            }
          }
        }
      });
    }, { level: "serializable" });

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        user_handle: credentialId,
      },
    };
  },
});
