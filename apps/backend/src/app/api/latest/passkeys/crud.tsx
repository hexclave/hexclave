import { ensureUserExists } from "@/lib/request-checks";
import { PasskeyAuthMethod } from "@/generated/prisma/client";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { createCrudHandlers } from "@/route-handlers/crud-handler";
import { KnownErrors } from "@hexclave/shared";
import { PasskeysCrud, passkeysCrud } from "@hexclave/shared/dist/interface/crud/passkeys";
import { passkeyIdSchema, userIdOrMeSchema, yupObject } from "@hexclave/shared/dist/schema-fields";
import { StatusError, throwErr } from "@hexclave/shared/dist/utils/errors";
import { createLazyProxy } from "@hexclave/shared/dist/utils/proxies";

function passkeyToCrud(passkey: PasskeyAuthMethod): PasskeysCrud["Client"]["Read"] {
  return {
    id: passkey.authMethodId,
    user_id: passkey.projectUserId,
    display_name: passkey.displayName,
    created_at_millis: passkey.createdAt.getTime(),
    is_synced: passkey.credentialDeviceType === "multiDevice",
  };
}

// Passkeys are created with the /auth/passkey/register endpoint, as that requires a WebAuthn challenge
export const passkeysCrudHandlers = createLazyProxy(() => createCrudHandlers(passkeysCrud, {
  paramsSchema: yupObject({
    user_id: userIdOrMeSchema.defined(),
    passkey_id: passkeyIdSchema.defined(),
  }),
  querySchema: yupObject({
    user_id: userIdOrMeSchema.optional().meta({ openapiField: { onlyShowInOperations: ['List'] } }),
  }),
  async onList({ auth, query }) {
    if (auth.type === 'client') {
      const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());
      if (currentUserId !== query.user_id) {
        throw new StatusError(StatusError.Forbidden, 'Client can only list passkeys for their own user.');
      }
    }

    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    if (query.user_id != null) {
      await ensureUserExists(prisma, { tenancyId: auth.tenancy.id, userId: query.user_id });
    }

    const passkeys = await prisma.passkeyAuthMethod.findMany({
      where: {
        tenancyId: auth.tenancy.id,
        projectUserId: query.user_id,
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    return {
      items: passkeys.map(passkeyToCrud),
      is_paginated: false,
    };
  },
  async onUpdate({ auth, params, data }) {
    if (auth.type === 'client') {
      const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());
      if (currentUserId !== params.user_id) {
        throw new StatusError(StatusError.Forbidden, 'Client can only update passkeys for their own user.');
      }
    }

    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    await ensureUserExists(prisma, { tenancyId: auth.tenancy.id, userId: params.user_id });

    const updatedPasskeys = await prisma.passkeyAuthMethod.updateManyAndReturn({
      where: {
        tenancyId: auth.tenancy.id,
        authMethodId: params.passkey_id,
        projectUserId: params.user_id,
      },
      data: {
        displayName: data.display_name,
      },
    });
    if (updatedPasskeys.length === 0) {
      throw new StatusError(StatusError.NotFound, 'Passkey not found.');
    }
    return passkeyToCrud(updatedPasskeys[0]);
  },
  async onDelete({ auth, params }) {
    if (auth.type === 'client') {
      const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());
      if (currentUserId !== params.user_id) {
        throw new StatusError(StatusError.Forbidden, 'Client can only delete passkeys for their own user.');
      }
    }

    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    await ensureUserExists(prisma, { tenancyId: auth.tenancy.id, userId: params.user_id });

    // Serializable, as concurrent deletions of different passkeys could otherwise each see the other passkey as remaining
    await retryTransaction(prisma, async (tx) => {
      const { count } = await tx.authMethod.deleteMany({
        where: {
          tenancyId: auth.tenancy.id,
          id: params.passkey_id,
          projectUserId: params.user_id,
          passkeyAuthMethod: { isNot: null },
        },
      });
      if (count === 0) {
        throw new StatusError(StatusError.NotFound, 'Passkey not found.');
      }

      // Users shouldn't lock themselves out, but servers may remove any passkey, eg. if it was compromised
      if (auth.type === 'client') {
        const authConfig = auth.tenancy.config.auth;
        const enabledOAuthProviderIds = Object.entries(authConfig.oauth.providers)
          .filter(([, provider]) => provider.allowSignIn)
          .map(([providerId]) => providerId);
        // Auth methods stay on the user when the project disables them or when their sign-in email is disabled, so
        // their existence alone doesn't mean that the user can still sign in with them
        const usableAuthMethod = await tx.authMethod.findFirst({
          where: {
            tenancyId: auth.tenancy.id,
            projectUserId: params.user_id,
            OR: [
              { passkeyAuthMethod: { isNot: null } },
              { oauthAuthMethod: { configOAuthProviderId: { in: enabledOAuthProviderIds } } },
              { externalAuthMethod: { isNot: null } },
              ...authConfig.password.allowSignIn ? [
                { passwordAuthMethod: { isNot: null }, projectUser: { contactChannels: { some: { usedForAuth: "TRUE" as const } } } },
              ] : [],
              ...authConfig.otp.allowSignIn ? [
                { otpAuthMethod: { isNot: null }, projectUser: { contactChannels: { some: { usedForAuth: "TRUE" as const, isVerified: true } } } },
              ] : [],
            ],
          },
        });
        if (usableAuthMethod == null) {
          throw new StatusError(StatusError.BadRequest, 'You cannot delete this passkey as it is currently your only sign-in method.');
        }
      }
    }, { level: "serializable" });
  },
}));
