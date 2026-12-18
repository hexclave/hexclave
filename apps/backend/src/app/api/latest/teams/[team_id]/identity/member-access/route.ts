import { isMemberCredentialRevoked, memberCredentialVersion } from '@/lib/team-identity-access';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { adaptSchema, serverOrHigherAuthTypeSchema, userIdSchema, yupBoolean, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { jsonResponse } from '../schemas';

export const POST = createSmartRouteHandler({
  metadata: { summary: 'Check a team membership for an external credential', description: 'Checks membership and directory status, not session SSO or permissions. Omit membership_version only at issuance. Store the returned version and send it on every credential check. Deny when allowed is false; permanently revoke only when revoked is true.', tags: ['Teams'] },
  request: yupObject({
    auth: yupObject({ type: serverOrHigherAuthTypeSchema, tenancy: adaptSchema.defined() }).defined(),
    params: yupObject({ team_id: yupString().uuid().defined() }).defined(),
    body: yupObject({ user_id: userIdSchema.defined(), membership_version: yupString().length(64).optional().meta({ openapiField: { exampleValue: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef' } }) }).defined(),
  }),
  response: jsonResponse(yupObject({
    allowed: yupBoolean().defined(), revoked: yupBoolean().defined(), membership_version: yupString().nullable().defined(),
  }).defined()),
  async handler({ auth, params, body }) {
    const version = await memberCredentialVersion(auth.tenancy, params.team_id, body.user_id);
    const allowed = version != null && (body.membership_version === undefined || body.membership_version === version);
    const revoked = !allowed && body.membership_version !== undefined &&
      (version !== null || await isMemberCredentialRevoked(auth.tenancy, params.team_id, body.user_id, body.membership_version));
    return { statusCode: 200, bodyType: 'json', body: { allowed, revoked, membership_version: allowed ? version : null } };
  },
});
