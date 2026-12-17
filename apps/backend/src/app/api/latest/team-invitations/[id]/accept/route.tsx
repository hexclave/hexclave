import { ensureManualEnrollmentAllowed } from "@/lib/team-identity-access";
import { createTeamMembership } from "@/app/api/latest/team-memberships/crud";
import { logUserRestrictedInBackground } from "@/lib/compliance-events";
import { getItemQuantityForCustomer } from "@/lib/payments/customer-data";
import { arePlanLimitsEnforced, UNLIMITED_ITEM_CAPACITY } from "@/lib/plan-entitlements";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { globalPrismaClient } from "@/prisma-client";
import { VerificationCodeType } from "@/generated/prisma/client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { KnownErrors } from "@hexclave/shared";
import { adaptSchema, clientOrHigherAuthTypeSchema, userIdOrMeSchema, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { captureError } from "@hexclave/shared/dist/utils/errors";

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Accept a team invitation by ID",
    description: "Accepts a team invitation for the specified user. The user must have a verified email matching the invitation's recipient email. This marks the invitation as used and adds the user to the team.",
    tags: ["Teams"],
  },
  request: yupObject({
    auth: yupObject({
      type: clientOrHigherAuthTypeSchema,
      tenancy: adaptSchema.defined(),
      user: adaptSchema.optional(),
    }).defined(),
    params: yupObject({
      id: yupString().uuid().defined(),
    }).defined(),
    query: yupObject({
      user_id: userIdOrMeSchema.defined(),
    }).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({}).defined(),
  }),
  async handler({ auth, params, query }) {
    const userId = query.user_id;

    if (auth.type === 'client') {
      if (!auth.user) {
        throw new KnownErrors.CannotGetOwnUserWithoutUser();
      }
      if (userId !== auth.user.id) {
        throw new KnownErrors.CannotGetOwnUserWithoutUser();
      }

      if (auth.user.restricted_reason) {
        logUserRestrictedInBackground(auth.tenancy, {
          userId: auth.user.id,
          restrictedReason: auth.user.restricted_reason.type,
        });
        throw new KnownErrors.TeamInvitationRestrictedUserNotAllowed(auth.user.restricted_reason);
      }
    }

    // Look up the invitation (verification code) by ID
    const code = await globalPrismaClient.verificationCode.findUnique({
      where: {
        projectId_branchId_id: {
          projectId: auth.tenancy.project.id,
          branchId: auth.tenancy.branchId,
          id: params.id,
        },
        type: VerificationCodeType.TEAM_INVITATION,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (!code) {
      throw new KnownErrors.VerificationCodeNotFound();
    }

    const invitationData = code.data as { team_id: string };
    const invitationMethod = code.method as { email: string };

    // Verify that the target user has a verified email matching the invitation's recipient
    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    const matchingChannel = await prisma.contactChannel.findFirst({
      where: {
        tenancyId: auth.tenancy.id,
        projectUserId: userId,
        type: 'EMAIL',
        isVerified: true,
        value: invitationMethod.email,
      },
    });

    if (!matchingChannel) {
      throw new KnownErrors.VerificationCodeNotFound();
    }

    // Reject blocked enrollment before consuming the invitation. Membership creation rechecks under lock.
    await ensureManualEnrollmentAllowed(prisma.$primary(), auth.tenancy.id, invitationData.team_id, 'invitation');

    // Atomically mark the invitation as used before creating the membership.
    // This uses globalPrismaClient (not a tenancy transaction), so it must happen
    // outside retryTransaction to avoid being re-executed on retry after already committing.
    const updated = await globalPrismaClient.verificationCode.updateMany({
      where: {
        projectId: auth.tenancy.project.id,
        branchId: auth.tenancy.branchId,
        id: params.id,
        usedAt: null,
      },
      data: {
        usedAt: new Date(),
      },
    });

    if (updated.count === 0) {
      throw new KnownErrors.VerificationCodeNotFound();
    }

    // Read the seat cap from bulldozer-js BEFORE starting the Prisma
    // transaction. getItemQuantityForCustomer reads via HTTP from the
    // bulldozer-js server; keeping the call inside the transaction would
    // hold it open for the full HTTP round-trip, risking transaction
    // timeouts and connection-pool exhaustion.
    let maxDashboardAdmins: number | undefined;
    if (auth.tenancy.project.id === "internal" && arePlanLimitsEnforced()) {
      try {
        maxDashboardAdmins = await getItemQuantityForCustomer({
          prisma,
          tenancyId: auth.tenancy.id,
          customerId: invitationData.team_id,
          itemId: "dashboard_admins",
          customerType: "team",
        });
      } catch (error) {
        captureError("team-invitations:accept:dashboard-admins-seat-check", error);
        maxDashboardAdmins = UNLIMITED_ITEM_CAPACITY;
      }
    }

    await retryTransaction(prisma, async (tx) => {
      if (maxDashboardAdmins !== undefined) {
        const currentMemberCount = await tx.teamMember.count({
          where: {
            tenancyId: auth.tenancy.id,
            teamId: invitationData.team_id,
          },
        });
        if (currentMemberCount + 1 > maxDashboardAdmins) {
          throw new KnownErrors.ItemQuantityInsufficientAmount("dashboard_admins", invitationData.team_id, -1);
        }
      }

      const oldMembership = await tx.teamMember.findUnique({
        where: {
          tenancyId_projectUserId_teamId: {
            tenancyId: auth.tenancy.id,
            projectUserId: userId,
            teamId: invitationData.team_id,
          },
        },
      });

      if (!oldMembership) {
        await createTeamMembership(auth.tenancy, { team_id: invitationData.team_id, user_id: userId }, 'invitation');
      }
    });

    return {
      statusCode: 200,
      bodyType: "json",
      body: {},
    };
  },
});
