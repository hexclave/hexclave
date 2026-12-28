import { removeManagedMembership } from "@/lib/team-identity";
import { ensureManualEnrollmentAllowed, ensureTeamSso } from "@/lib/team-identity-access";
import { withExternalDbSyncUpdate } from "@/lib/external-db-sync";
import { grantDefaultTeamPermissions, listPermissions } from "@/lib/permissions";
import { lockTeamForUpdate, ensureTeamMembershipDoesNotExist, ensureTeamMembershipExists, ensureUserExists, ensureUserTeamPermissionExists } from "@/lib/request-checks";
import { Tenancy } from "@/lib/tenancies";
import { PrismaTransaction } from "@/lib/types";
import { sendTeamMembershipCreatedWebhook, sendTeamMembershipDeletedWebhook, sendTeamPermissionCreatedWebhook } from "@/lib/webhooks";
import { enqueueWorkflowEvent } from "@/lib/workflows/events";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { createCrudHandlers } from "@/route-handlers/crud-handler";
import { runAsynchronouslyAndWaitUntil } from "@/utils/background-tasks";
import { KnownErrors } from "@hexclave/shared";
import { teamMembershipsCrud } from "@hexclave/shared/dist/interface/crud/team-memberships";
import { userIdOrMeSchema, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { StatusError, throwErr } from "@hexclave/shared/dist/utils/errors";
import { createLazyProxy } from "@hexclave/shared/dist/utils/proxies";


export async function addUserToTeam(tx: PrismaTransaction, options: {
  tenancy: Tenancy,
  teamId: string,
  userId: string,
  type: 'member' | 'creator',
}) {
  await tx.teamMember.create({
    data: withExternalDbSyncUpdate({
      projectUserId: options.userId,
      teamId: options.teamId,
      tenancyId: options.tenancy.id,
    }),
  });

  const result = await grantDefaultTeamPermissions(tx, {
    tenancy: options.tenancy,
    userId: options.userId,
    teamId: options.teamId,
    type: options.type,
  });

  return {
    directPermissionIds: result.grantedPermissionIds,
  };
}


export async function createTeamMembership(tenancy: Tenancy, params: { team_id: string, user_id: string }, source: 'direct' | {
  claimInvitation: (tx: PrismaTransaction) => Promise<void>,
  maxDashboardAdmins?: number,
}) {
  const prisma = await getPrismaClientForTenancy(tenancy);
  const result = await retryTransaction(prisma, async (tx) => {
    await ensureUserExists(tx, {
      tenancyId: tenancy.id,
      userId: params.user_id,
    });

    await lockTeamForUpdate(tx, {
      tenancyId: tenancy.id,
      teamId: params.team_id,
    });

    if (source === 'direct') {
      await ensureManualEnrollmentAllowed(tx, tenancy.id, params.team_id, 'direct');
      await ensureTeamMembershipDoesNotExist(tx, {
        tenancyId: tenancy.id,
        teamId: params.team_id,
        userId: params.user_id
      });
    } else {
      const member = await tx.teamMember.findUnique({
        where: { tenancyId_projectUserId_teamId: { tenancyId: tenancy.id, projectUserId: params.user_id, teamId: params.team_id } },
        select: { teamId: true },
      });
      if (!member) {
        await ensureManualEnrollmentAllowed(tx, tenancy.id, params.team_id, 'invitation');
        if (source.maxDashboardAdmins !== undefined) {
          const count = await tx.teamMember.count({ where: { tenancyId: tenancy.id, teamId: params.team_id } });
          if (count + 1 > source.maxDashboardAdmins) {
            throw new KnownErrors.ItemQuantityInsufficientAmount('dashboard_admins', params.team_id, -1);
          }
        }
      }
      await source.claimInvitation(tx);
      if (member) return null;
    }

    const user = await tx.projectUser.findUnique({
      where: {
        tenancyId_projectUserId: {
          tenancyId: tenancy.id,
          projectUserId: params.user_id,
        },
      },
    });

    if (!user) {
      throw new KnownErrors.UserNotFound();
    }

    const addResult = await addUserToTeam(tx, {
      tenancy,
      teamId: params.team_id,
      userId: params.user_id,
      type: 'member',
    });

    // Workflow platform events ride the entity transaction (transactional
    // outbox); the Svix webhooks below stay fire-and-forget post-commit.
    await enqueueWorkflowEvent(tx, { tenancy, type: "team_membership.created", payload: { team_id: params.team_id, user_id: params.user_id } });
    for (const permissionId of addResult.directPermissionIds) {
      await enqueueWorkflowEvent(tx, { tenancy, type: "team_permission.created", payload: { id: permissionId, team_id: params.team_id, user_id: params.user_id } });
    }

    return addResult;
  });

  const data = {
    team_id: params.team_id,
    user_id: params.user_id,
  };
  if (!result) return data;

  runAsynchronouslyAndWaitUntil((async () => {
    await sendTeamMembershipCreatedWebhook({
      projectId: tenancy.project.id,
      data,
    });

    await Promise.all(
      result.directPermissionIds.map((permissionId) =>
        sendTeamPermissionCreatedWebhook({
          projectId: tenancy.project.id,
          data: {
            id: permissionId,
            team_id: params.team_id,
            user_id: params.user_id,
          }
        })
      )
    );
  })());

  return data;
}

export const teamMembershipsCrudHandlers = createLazyProxy(() => createCrudHandlers(teamMembershipsCrud, {
  onPrepare: async ({ auth, params }) => {
    const teamId = params.team_id;
    if (teamId) await ensureTeamSso(auth, teamId);
  },
  paramsSchema: yupObject({
    team_id: yupString().uuid().defined(),
    user_id: userIdOrMeSchema.defined(),
  }),
  onCreate: async ({ auth, params }) => await createTeamMembership(auth.tenancy, params, 'direct'),
  onDelete: async ({ auth, params }) => {
    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    await retryTransaction(prisma, async (tx) => {
      const key = { tenancyId: auth.tenancy.id, teamId: params.team_id };
      await lockTeamForUpdate(tx, key);
      // Clients need $remove_members only for other users. Active directory
      // bindings block all manual removal, including self-removal.
      if (auth.type === 'client') {
        const currentUserId = auth.user?.id ?? throwErr(new KnownErrors.CannotGetOwnUserWithoutUser());

        if (params.user_id !== currentUserId) {
          await ensureUserTeamPermissionExists(tx, {
            tenancy: auth.tenancy,
            teamId: params.team_id,
            userId: auth.user?.id ?? throwErr('auth.user is null'),
            permissionId: "$remove_members",
            errorType: 'required',
            recursive: true,
          });
        }
      }

      await ensureTeamMembershipExists(tx, {
        tenancyId: auth.tenancy.id,
        teamId: params.team_id,
        userId: params.user_id,
      });

      const binding = await tx.teamDirectoryUser.findFirst({
        where: { ...key, projectUserId: params.user_id, active: true }, select: { id: true },
      });
      if (binding) throw new StatusError(StatusError.Conflict, 'Deactivate this member in the SCIM directory before removing them.');

      // The team lock above serializes concurrent removals, so two of them can't both pass these checks and leave the
      // team without members or without anyone who can remove members.
      if (auth.project.id === "internal") {
        const memberCount = await tx.teamMember.count({
          where: { tenancyId: auth.tenancy.id, teamId: params.team_id },
        });
        if (memberCount === 1) {
          throw new KnownErrors.CannotRemoveLastDashboardTeamMember();
        }
        const managers = await listPermissions(tx, {
          tenancy: auth.tenancy,
          scope: "team",
          teamId: params.team_id,
          permissionId: "$remove_members",
          recursive: true,
        });
        if (managers.some(manager => manager.user_id === params.user_id) && !managers.some(manager => manager.user_id !== params.user_id)) {
          throw new KnownErrors.CannotRemoveLastDashboardTeamManager();
        }
      }

      await removeManagedMembership(tx, auth.tenancy, params.team_id, params.user_id);
    });

    runAsynchronouslyAndWaitUntil(sendTeamMembershipDeletedWebhook({
      projectId: auth.project.id,
      data: {
        team_id: params.team_id,
        user_id: params.user_id,
      },
    }));
  },
}));
