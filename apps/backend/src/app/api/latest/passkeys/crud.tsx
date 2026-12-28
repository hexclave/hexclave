import { ensureUserExists } from "@/lib/request-checks";
import { getPrismaClientForTenancy } from "@/prisma-client";
import { createCrudHandlers } from "@/route-handlers/crud-handler";
import { KnownErrors } from "@hexclave/shared";
import { passkeysCrud } from "@hexclave/shared/dist/interface/crud/passkeys";
import { passkeyIdSchema, userIdOrMeSchema, yupObject } from "@hexclave/shared/dist/schema-fields";
import { StatusError, throwErr } from "@hexclave/shared/dist/utils/errors";
import { createLazyProxy } from "@hexclave/shared/dist/utils/proxies";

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
      items: passkeys.map((passkey) => ({
        id: passkey.authMethodId,
        user_id: passkey.projectUserId,
        created_at_millis: passkey.createdAt.getTime(),
        is_synced: passkey.credentialDeviceType === "multiDevice",
      })),
      is_paginated: false,
    };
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

    const { count } = await prisma.authMethod.deleteMany({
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
  },
}));
