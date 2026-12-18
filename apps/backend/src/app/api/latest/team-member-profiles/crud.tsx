import { ensureTeamSso } from "@/lib/team-identity-access";
import { Prisma } from "@/generated/prisma/client";
import { withExternalDbSyncUpdate } from "@/lib/external-db-sync";
import { ensureTeamExists, ensureTeamMembershipExists, ensureUserExists, ensureUserTeamPermissionExists } from "@/lib/request-checks";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { createCrudHandlers } from "@/route-handlers/crud-handler";
import { uploadAndGetUrl } from "@/s3";
import { KnownErrors } from "@hexclave/shared";
import { teamMemberProfilesCrud } from "@hexclave/shared/dist/interface/crud/team-member-profiles";
import { userIdOrMeSchema, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { StatusError, throwErr } from "@hexclave/shared/dist/utils/errors";
import { createLazyProxy } from "@hexclave/shared/dist/utils/proxies";
import { userFullInclude, userPrismaToCrud } from "../users/crud";

const fullInclude = { projectUser: { include: userFullInclude } };

function prismaToCrud(prisma: Prisma.TeamMemberGetPayload<{ include: typeof fullInclude }>, config: { onboarding: { requireEmailVerification?: boolean } }) {
  return {
    team_id: prisma.teamId,
    user_id: prisma.projectUserId,
    display_name: prisma.displayName ?? prisma.projectUser.displayName,
    profile_image_url: prisma.profileImageUrl ?? prisma.projectUser.profileImageUrl,
    user: userPrismaToCrud(prisma.projectUser, config),
  };
}

export const teamMemberProfilesCrudHandlers = createLazyProxy(() => createCrudHandlers(teamMemberProfilesCrud, {
  onPrepare: async ({ auth, params, query, type }) => {
    const teamId = type === 'list' ? query.team_id : params.team_id;
    if (teamId) await ensureTeamSso(auth, teamId);
  },
  querySchema: yupObject({
    user_id: userIdOrMeSchema.optional().meta({ openapiField: { onlyShowInOperations: ['List'] } }),
    team_id: yupString().uuid().optional().meta({ openapiField: { onlyShowInOperations: ['List'] } }),
  }),
  paramsSchema: yupObject({
    team_id: yupString().uuid().defined(),
    user_id: userIdOrMeSchema.defined(),
  }),
  onList: async ({ auth, query }) => {
    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    return await retryTransaction(prisma, async (tx) => {
      if (auth.type === 'client') {
        // Client can only:
        // - list users in their own team if they have the $read_members permission
        // - list their own profile

        const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());

        if (!query.team_id) {
          throw new StatusError(StatusError.BadRequest, 'team_id is required for access type client');
        }

        await ensureTeamMembershipExists(tx, { tenancyId: auth.tenancy.id, teamId: query.team_id, userId: currentUserId });

        if (query.user_id !== currentUserId) {
          await ensureUserTeamPermissionExists(tx, {
            tenancy: auth.tenancy,
            teamId: query.team_id,
            userId: currentUserId,
            permissionId: '$read_members',
            errorType: 'required',
            recursive: true,
          });
        }
      } else {
        if (query.team_id) {
          await ensureTeamExists(tx, { tenancyId: auth.tenancy.id, teamId: query.team_id });
        }
        if (query.user_id) {
          await ensureUserExists(tx, { tenancyId: auth.tenancy.id, userId: query.user_id });
        }
      }

      const db = await tx.teamMember.findMany({
        where: {
          tenancyId: auth.tenancy.id,
          teamId: query.team_id,
          projectUserId: query.user_id,
        },
        orderBy: {
          createdAt: 'asc',
        },
        include: fullInclude,
      });

      return {
        items: db.map((user) => prismaToCrud(user, auth.tenancy.config)),
        is_paginated: false,
      };
    });
  },
  onRead: async ({ auth, params }) => {
    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    return await retryTransaction(prisma, async (tx) => {
      if (auth.type === 'client') {
        const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());
        if (params.user_id !== currentUserId) {
          await ensureUserTeamPermissionExists(tx, {
            tenancy: auth.tenancy,
            teamId: params.team_id,
            userId: currentUserId,
            permissionId: '$read_members',
            errorType: 'required',
            recursive: true,
          });
        }
      }

      await ensureTeamMembershipExists(tx, { tenancyId: auth.tenancy.id, teamId: params.team_id, userId: params.user_id });

      const db = await tx.teamMember.findUnique({
        where: {
          tenancyId_projectUserId_teamId: {
            tenancyId: auth.tenancy.id,
            projectUserId: params.user_id,
            teamId: params.team_id,
          },
        },
        include: fullInclude,
      });

      if (!db) {
        // This should never happen because of the check above
        throw new KnownErrors.TeamMembershipNotFound(params.team_id, params.user_id);
      }

      return prismaToCrud(db, auth.tenancy.config);
    });
  },
  onUpdate: async ({ auth, data, params }) => {
    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    return await retryTransaction(prisma, async (tx) => {
      if (auth.type === 'client') {
        const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());
        if (params.user_id !== currentUserId) {
          throw new StatusError(StatusError.Forbidden, 'Cannot update another user\'s profile');
        }
      }

      await ensureTeamMembershipExists(tx, {
        tenancyId: auth.tenancy.id,
        teamId: params.team_id,
        userId: params.user_id,
      });

      const db = await tx.teamMember.update({
        where: {
          tenancyId_projectUserId_teamId: {
            tenancyId: auth.tenancy.id,
            projectUserId: params.user_id,
            teamId: params.team_id,
          },
        },
        data: withExternalDbSyncUpdate({
          displayName: data.display_name,
          profileImageUrl: await uploadAndGetUrl(data.profile_image_url, "team-member-profile-images")
        }),
        include: fullInclude,
      });

      return prismaToCrud(db, auth.tenancy.config);
    });
  },
}));
