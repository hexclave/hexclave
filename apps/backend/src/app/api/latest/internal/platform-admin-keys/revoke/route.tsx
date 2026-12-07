
import { ensureInternalProjectPlatformAdmin } from "@/lib/platform-admin";
import { globalPrismaClient } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { KnownErrors } from "@hexclave/shared";
import { yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { adminKeySetSchema, adminKeySetToApiShape, getProjectOrThrow, platformAdminAuthSchema } from "../admin-key-sets";

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Revoke a super secret admin key on any project",
    description: "Revokes an API key set that holds a super secret admin key. Revoking an already-revoked set keeps its original revocation time. Internal, platform-admin only.",
    tags: ["Internal"],
    hidden: true,
  },
  request: yupObject({
    auth: platformAdminAuthSchema,
    body: yupObject({
      project_id: yupString().defined(),
      api_key_id: yupString().uuid().defined(),
    }).defined(),
    method: yupString().oneOf(["POST"]).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: adminKeySetSchema,
  }),
  handler: async ({ auth, body }) => {
    await ensureInternalProjectPlatformAdmin(auth);
    const project = await getProjectOrThrow(body.project_id);

    // Only sets with an admin key, so this can't revoke a customer's server-only set.
    const where = { projectId: project.id, id: body.api_key_id, superSecretAdminKey: { not: null } };
    // Filtering on manuallyRevokedAt keeps the first revocation time on a repeat revoke.
    await globalPrismaClient.apiKeySet.updateMany({
      where: { ...where, manuallyRevokedAt: null },
      data: { manuallyRevokedAt: new Date() },
    });
    const set = await globalPrismaClient.apiKeySet.findFirst({ where });
    if (set == null) {
      throw new KnownErrors.ApiKeyNotFound();
    }

    return {
      statusCode: 200,
      bodyType: "json" as const,
      body: adminKeySetToApiShape(set),
    };
  },
});
