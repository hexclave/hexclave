// An "admin key set" is any ApiKeySet row with a super secret admin key,
// whether a platform admin or the customer made it.

import { ApiKeySet } from "@/generated/prisma/client";
import { globalPrismaClient } from "@/prisma-client";
import { KnownErrors } from "@hexclave/shared";
import { adaptSchema, clientOrHigherAuthTypeSchema, yupBoolean, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { throwErr } from "@hexclave/shared/dist/utils/errors";

export const platformAdminAuthSchema = yupObject({
  type: clientOrHigherAuthTypeSchema.defined(),
  user: adaptSchema,
  project: adaptSchema.defined(),
}).defined();

export const adminKeySetSchema = yupObject({
  id: yupString().defined(),
  description: yupString().defined(),
  super_secret_admin_key_last_four: yupString().defined(),
  // Revoking a set revokes every key in it, so the page warns about these.
  also_has_secret_server_key: yupBoolean().defined(),
  also_has_publishable_client_key: yupBoolean().defined(),
  created_at_millis: yupNumber().defined(),
  expires_at_millis: yupNumber().defined(),
  manually_revoked_at_millis: yupNumber().nullable().defined(),
}).defined();

export function adminKeySetToApiShape(set: ApiKeySet) {
  const superSecretAdminKey = set.superSecretAdminKey ?? throwErr(`ApiKeySet ${set.id} has no super secret admin key; admin key set queries must filter on superSecretAdminKey not null`);
  return {
    id: set.id,
    description: set.description,
    super_secret_admin_key_last_four: superSecretAdminKey.slice(-4),
    also_has_secret_server_key: set.secretServerKey != null,
    also_has_publishable_client_key: set.publishableClientKey != null,
    created_at_millis: set.createdAt.getTime(),
    expires_at_millis: set.expiresAt.getTime(),
    manually_revoked_at_millis: set.manuallyRevokedAt?.getTime() ?? null,
  };
}

export async function getProjectOrThrow(projectId: string) {
  const project = await globalPrismaClient.project.findUnique({
    where: { id: projectId },
    select: { id: true, displayName: true },
  });
  if (project == null) {
    throw new KnownErrors.ProjectNotFound(projectId);
  }
  return project;
}
