import { normalizeEmail } from "@/lib/emails";
import { ensureManualEnrollmentAllowed, ensureTeamSso } from "@/lib/team-identity-access";
import { ensureUserTeamPermissionExists } from "@/lib/request-checks";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { KnownErrors } from "@hexclave/shared";
import { adaptSchema, clientOrHigherAuthTypeSchema, teamIdSchema, teamInvitationCallbackUrlSchema, teamInvitationEmailSchema, yupBoolean, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { teamInvitationCodeHandler } from "../accept/verification-code-handler";

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Send an email to invite a user to a team",
    description: "The user receiving this email can join the team by clicking on the link in the email. If the user does not have an account yet, they will be prompted to create one.",
    tags: ["Teams"],
  },
  request: yupObject({
    auth: yupObject({
      type: clientOrHigherAuthTypeSchema,
      tenancy: adaptSchema.defined(),
      user: adaptSchema.optional(),
      refreshTokenId: adaptSchema.optional(),
    }).defined(),
    body: yupObject({
      team_id: teamIdSchema.defined(),
      email: teamInvitationEmailSchema.defined(),
      callback_url: teamInvitationCallbackUrlSchema.defined(),
    }).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      success: yupBoolean().oneOf([true]).defined(),
      id: yupString().uuid().defined(),
    }).defined(),
  }),
  async handler({ auth, body }) {
    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    await retryTransaction(prisma, async (tx) => {
      if (auth.type === "client") {
        if (!auth.user) throw new KnownErrors.UserAuthenticationRequired();

        await ensureTeamSso(auth, body.team_id, tx);
        await ensureUserTeamPermissionExists(tx, {
          tenancy: auth.tenancy,
          userId: auth.user.id,
          teamId: body.team_id,
          permissionId: "$invite_members",
          errorType: 'required',
          recursive: true,
        });
      }
      await ensureManualEnrollmentAllowed(tx, auth.tenancy.id, body.team_id, 'invitation');
    });

    const codeObj = await teamInvitationCodeHandler.sendCode({
      tenancy: auth.tenancy,
      data: {
        team_id: body.team_id,
      },
      method: {
        // Invitations are matched to users by comparing this to their contact channels, see getInvitationEmailsForContactChannel
        email: normalizeEmail(body.email),
      },
      callbackUrl: body.callback_url,
    }, {});

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        success: true,
        id: codeObj.id,
      },
    };
  },
});
