import { setScimToken } from '@/lib/team-identity-settings';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { throwErr } from '@hexclave/shared/dist/utils/errors';
import { identityRequest, jsonResponse } from '../schemas';

const request = identityRequest.shape({
  query: yupObject({ expected_version: yupString().min(1).max(64).defined() }).defined(),
});

export const POST = createSmartRouteHandler({
  metadata: { summary: 'Enable SCIM or rotate the team directory token', description: 'Project administrators, servers and authorized team managers with both $update_team and $remove_members can issue a token. Returns the new bearer token once. First enablement revokes existing membership keys, clears team SSO grants and disables auto-join. Rotation immediately invalidates the previous token without repeating those changes. Pass the version from GET /teams/{team_id}/identity as expected_version. On 409, reload and review before retrying.', tags: ['Teams'] },
  request,
  response: jsonResponse(yupObject({ token: yupString().defined(), version: yupString().defined() }).defined()),
  async handler({ auth, params, query }) {
    const { token, version } = await setScimToken(auth, params.team_id, true, query.expected_version);
    return { statusCode: 200, bodyType: 'json', body: { token: token ?? throwErr('Missing new directory token'), version } };
  },
});

export const DELETE = createSmartRouteHandler({
  metadata: { summary: 'Disconnect the directory and revoke its token', description: 'Deletes the directory bindings and retains current team memberships. Pass the version from GET /teams/{team_id}/identity as expected_version. On 409, reload and verify the directory before retrying.', tags: ['Teams'] },
  request,
  response: jsonResponse(yupObject({ version: yupString().defined() }).defined()),
  async handler({ auth, params, query }) {
    const { version } = await setScimToken(auth, params.team_id, false, query.expected_version);
    return { statusCode: 200, bodyType: 'json', body: { version } };
  },
});
