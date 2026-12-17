import { memberCredentialVersion } from '@/lib/team-identity-access';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { adaptSchema, serverOrHigherAuthTypeSchema, userIdSchema, yupBoolean, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { jsonResponse } from '../schemas';

export const POST = createSmartRouteHandler({
  metadata: { summary: 'Check a team membership for an external credential', description: 'Checks membership and directory status, not session SSO or permissions.', tags: ['Teams'] },
  request: yupObject({
    auth: yupObject({ type: serverOrHigherAuthTypeSchema, tenancy: adaptSchema.defined() }).defined(),
    params: yupObject({ team_id: yupString().uuid().defined() }).defined(),
    body: yupObject({ user_id: userIdSchema.defined(), membership_version: yupString().length(64).optional() }).defined(),
  }),
  response: jsonResponse(yupObject({
    allowed: yupBoolean().defined(), membership_version: yupString().nullable().defined(),
  }).defined()),
  async handler({ auth, params, body }) {
    const version = await memberCredentialVersion(auth.tenancy, params.team_id, body.user_id);
    const allowed = version != null && (body.membership_version === undefined || body.membership_version === version);
    return { statusCode: 200, bodyType: 'json', body: { allowed, membership_version: allowed ? version : null } };
  },
});
