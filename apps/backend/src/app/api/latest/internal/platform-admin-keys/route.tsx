// Platform admins create and list admin keys for any project. The description
// records who made the key and why; customers see it in their Project Keys
// table, which is intended, so they can audit and revoke staff keys.

import { ensureInternalProjectPlatformAdmin } from "@/lib/platform-admin";
import { globalPrismaClient } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { yupArray, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { generateSecureRandomString } from "@hexclave/shared/dist/utils/crypto";
import { StatusError } from "@hexclave/shared/dist/utils/errors";
import { generateUuid } from "@hexclave/shared/dist/utils/uuids";
import { adminKeySetSchema, adminKeySetToApiShape, getProjectOrThrow, platformAdminAuthSchema } from "./admin-key-sets";

export const GET = createSmartRouteHandler({
  metadata: {
    summary: "List a project's super secret admin keys",
    description: "Lists every API key set with a super secret admin key on the given project, including revoked and expired ones. Internal, platform-admin only.",
    tags: ["Internal"],
    hidden: true,
  },
  request: yupObject({
    auth: platformAdminAuthSchema,
    query: yupObject({
      project_id: yupString().defined(),
    }).defined(),
    method: yupString().oneOf(["GET"]).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      project: yupObject({
        id: yupString().defined(),
        display_name: yupString().defined(),
      }).defined(),
      items: yupArray(adminKeySetSchema).defined(),
    }).defined(),
  }),
  handler: async ({ auth, query }) => {
    await ensureInternalProjectPlatformAdmin(auth);
    const project = await getProjectOrThrow(query.project_id);
    const sets = await globalPrismaClient.apiKeySet.findMany({
      where: { projectId: project.id, superSecretAdminKey: { not: null } },
      orderBy: { createdAt: "desc" },
    });
    return {
      statusCode: 200,
      bodyType: "json" as const,
      body: {
        project: { id: project.id, display_name: project.displayName },
        items: sets.map(adminKeySetToApiShape),
      },
    };
  },
});

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Create a super secret admin key for any project",
    description: "Creates an API key set holding only a super secret admin key on the given project. The full key is returned once and can't be read again. Internal, platform-admin only.",
    tags: ["Internal"],
    hidden: true,
  },
  request: yupObject({
    auth: platformAdminAuthSchema,
    body: yupObject({
      project_id: yupString().defined(),
      reason: yupString().trim().min(1).max(500).defined(),
      expires_at_millis: yupNumber().integer().defined(),
    }).defined(),
    method: yupString().oneOf(["POST"]).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      super_secret_admin_key: yupString().defined(),
      key_set: adminKeySetSchema,
    }).defined(),
  }),
  handler: async ({ auth, body }) => {
    const user = await ensureInternalProjectPlatformAdmin(auth);
    const project = await getProjectOrThrow(body.project_id);
    if (body.expires_at_millis <= Date.now()) {
      throw new StatusError(400, "expires_at_millis must be in the future.");
    }

    const superSecretAdminKey = `sak_${generateSecureRandomString()}`;
    const set = await globalPrismaClient.apiKeySet.create({
      data: {
        id: generateUuid(),
        projectId: project.id,
        description: `Created by Hexclave platform admin ${user.primary_email ?? user.id}. Reason: ${body.reason}`,
        expiresAt: new Date(body.expires_at_millis),
        superSecretAdminKey,
      },
    });

    return {
      statusCode: 200,
      bodyType: "json" as const,
      body: {
        super_secret_admin_key: superSecretAdminKey,
        key_set: adminKeySetToApiShape(set),
      },
    };
  },
});

