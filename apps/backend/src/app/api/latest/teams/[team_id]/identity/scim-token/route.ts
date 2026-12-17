import { setScimToken } from '@/lib/team-identity-settings';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { throwErr } from '@hexclave/shared/dist/utils/errors';
import { identityRequest, jsonResponse } from '../schemas';

export const POST = createSmartRouteHandler({
  metadata: { summary: 'Enable SCIM or rotate the team directory token', description: 'Project administrators, servers and authorized team managers with both $update_team and $remove_members can issue a token. Returns the new bearer token once. First enablement revokes existing membership keys, clears team SSO grants and disables auto-join. Rotation immediately invalidates the previous token without repeating those changes.', tags: ['Teams'] },
  request: identityRequest,
  response: jsonResponse(yupObject({ token: yupString().defined() }).defined()),
  async handler({ auth, params }) {
    const token = await setScimToken(auth, params.team_id, true) ?? throwErr('Missing new directory token');
    return { statusCode: 200, bodyType: 'json', body: { token } };
  },
});

export const DELETE = createSmartRouteHandler({
  metadata: { summary: 'Disconnect the directory and revoke its token', description: 'Deletes the directory bindings and retains current team memberships.', tags: ['Teams'] },
  request: identityRequest,
  response: jsonResponse(yupObject({}).defined()),
  async handler({ auth, params }) {
    await setScimToken(auth, params.team_id, false);
    return { statusCode: 200, bodyType: 'json', body: {} };
  },
});
