import { limitAuthAttempts } from "@/lib/auth-rate-limit";
import { recordExternalDbSyncRefreshTokenDeletionsForUser } from "@/lib/external-db-sync";
import { getPrismaClientForTenancy, globalPrismaClient, retryTransaction } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { KnownErrors } from "@hexclave/shared";
import { getPasswordError } from "@hexclave/shared/dist/helpers/password";
import { adaptSchema, clientOrHigherAuthTypeSchema, passwordSchema, yupNumber, yupObject, yupString, yupTuple } from "@hexclave/shared/dist/schema-fields";
import { HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";
import { comparePassword, hashPassword } from "@hexclave/shared/dist/utils/hashes";

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Update password",
    description: "Update the password of the current user, requires the old password",
    tags: ["Password"],
  },
  request: yupObject({
    auth: yupObject({
      type: clientOrHigherAuthTypeSchema,
      tenancy: adaptSchema,
      user: adaptSchema.defined(),
    }).defined(),
    body: yupObject({
      old_password: passwordSchema.defined(),
      new_password: passwordSchema.defined(),
    }).defined(),
    headers: yupObject({
      "x-stack-refresh-token": yupTuple([yupString().optional()]).optional(),
    }).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["success"]).defined(),
  }),
  async handler({ auth: { tenancy, user }, body: { old_password, new_password }, headers: { "x-stack-refresh-token": refreshToken } }, fullReq) {
    if (!tenancy.config.auth.password.allowSignIn) {
      throw new KnownErrors.PasswordAuthenticationNotEnabled();
    }

    const passwordError = getPasswordError(new_password);
    if (passwordError) {
      throw passwordError;
    }

    await limitAuthAttempts(tenancy.id, "password-update", { userId: user.id });
    const prisma = await getPrismaClientForTenancy(tenancy);
    await retryTransaction(prisma, async (tx) => {
      const authMethods = await tx.passwordAuthMethod.findMany({
        where: {
          tenancyId: tenancy.id,
          projectUserId: user.id,
        },
      });

      if (authMethods.length > 1) {
        throw new HexclaveAssertionError("User has multiple password auth methods.", {
          tenancyId: tenancy.id,
          projectUserId: user.id,
        });
      } else if (authMethods.length === 0) {
        throw new KnownErrors.UserDoesNotHavePassword();
      }

      const authMethod = authMethods[0];

      if (!await comparePassword(old_password, authMethod.passwordHash)) {
        throw new KnownErrors.PasswordConfirmationMismatch();
      }

      await tx.passwordAuthMethod.update({
        where: {
          tenancyId_authMethodId: {
            tenancyId: tenancy.id,
            authMethodId: authMethod.authMethodId,
          },
        },
        data: {
          passwordHash: await hashPassword(new_password),
        },
      });
    });

    // reset all other refresh tokens
    await recordExternalDbSyncRefreshTokenDeletionsForUser(globalPrismaClient, {
      tenancyId: tenancy.id,
      projectUserId: user.id,
      excludeRefreshToken: refreshToken?.[0],
    });

    await globalPrismaClient.projectUserRefreshToken.deleteMany({
      where: {
        tenancyId: tenancy.id,
        projectUserId: user.id,
        ...refreshToken ? {
          NOT: {
            refreshToken: refreshToken[0],
          },
        } : {},
      },
    });

    return {
      statusCode: 200,
      bodyType: "success",
    };
  },
});
