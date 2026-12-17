import { getTeamIdentityAccess } from '@/lib/team-identity-access';
import { getPrismaClientForTenancy, retryTransaction } from '@/prisma-client';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { yupBoolean, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { identityRequest, jsonResponse } from '../schemas';

export const GET = createSmartRouteHandler({
  metadata: { summary: 'Check team access for the current session', description: 'Checks current membership, managed directory status and the session used to sign in.', tags: ['Teams'] },
  request: identityRequest,
  response: jsonResponse(yupObject({
    allowed: yupBoolean().defined(),
    require_sso: yupBoolean().defined(),
    provider_id: yupString().nullable().defined(),
    sso_verified: yupBoolean().defined(),
  }).defined()),
  async handler({ auth, params }) {
    const db = await getPrismaClientForTenancy(auth.tenancy);
    const body = await retryTransaction(db, tx => getTeamIdentityAccess(tx, auth, params.team_id));
    return { statusCode: 200, bodyType: 'json', body };
  },
});
