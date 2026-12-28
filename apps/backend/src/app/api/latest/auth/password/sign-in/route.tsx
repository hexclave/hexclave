import { limitAuthAttempts } from "@/lib/auth-rate-limit";
import { getAuthContactChannelWithEmailNormalization } from "@/lib/contact-channel";
import { logSignInAttemptInBackground } from "@/lib/compliance-events";
import { getApiUrlForRequest } from "@/lib/request-api-url";
import { createAuthTokens } from "@/lib/tokens";
import { getPrismaClientForTenancy } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { KnownErrors } from "@hexclave/shared";
import { adaptSchema, clientOrHigherAuthTypeSchema, emailSchema, passwordSchema, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";
import { comparePassword } from "@hexclave/shared/dist/utils/hashes";
import { createMfaRequiredError } from "../../mfa/sign-in/verification-code-handler";

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Sign in with email and password",
    description: "Sign in to an account with email and password",
    tags: ["Password"],
  },
  request: yupObject({
    auth: yupObject({
      type: clientOrHigherAuthTypeSchema,
      tenancy: adaptSchema,
    }).defined(),
    body: yupObject({
      email: emailSchema.defined().nonEmpty(),
      password: passwordSchema.defined(),
    }).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      access_token: yupString().defined(),
      refresh_token: yupString().defined(),
      user_id: yupString().defined(),
    }).defined(),
  }),
  async handler({ auth: { tenancy }, body: { email, password } }, fullReq) {
    if (!tenancy.config.auth.password.allowSignIn) {
      throw new KnownErrors.PasswordAuthenticationNotEnabled();
    }

    const prisma = await getPrismaClientForTenancy(tenancy);
    const contactChannel = await getAuthContactChannelWithEmailNormalization(
      prisma,
      {
        tenancyId: tenancy.id,
        type: "EMAIL",
        value: email,
      }
    );

    await limitAuthAttempts(tenancy.id, "password", contactChannel ? { userId: contactChannel.projectUserId } : { email });
    const passwordAuthMethod = contactChannel?.projectUser.authMethods.find((m) => m.passwordAuthMethod)?.passwordAuthMethod;

    // we compare the password even if the authMethod doesn't exist to prevent timing attacks
    if (!await comparePassword(password, passwordAuthMethod?.passwordHash || "")) {
      logSignInAttemptInBackground(tenancy, {
        outcome: "failed",
        method: "password",
        failureReason: "invalid_password",
        email,
      });
      throw new KnownErrors.EmailPasswordMismatch();
    }

    if (!contactChannel || !passwordAuthMethod) {
      throw new HexclaveAssertionError("This should never happen (the comparePassword call should've already caused this to fail)");
    }

    if (contactChannel.projectUser.requiresTotpMfa) {
      throw await createMfaRequiredError({
        project: tenancy.project,
        branchId: tenancy.branchId,
        isNewUser: false,
        userId: contactChannel.projectUser.projectUserId,
        method: "password",
        email,
      });
    }

    const { refreshToken, accessToken } = await createAuthTokens({
      tenancy,
      projectUserId: contactChannel.projectUser.projectUserId,
      apiUrl: getApiUrlForRequest(fullReq),
    });
    logSignInAttemptInBackground(tenancy, {
      outcome: "success",
      method: "password",
      email,
      userId: contactChannel.projectUser.projectUserId,
    });

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        access_token: accessToken,
        refresh_token: refreshToken,
        user_id: contactChannel.projectUser.projectUserId,
      }
    };
  },
});
