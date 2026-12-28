import { getOidcFingerprint } from '@/lib/team-identity-policy';
import { providerInfo } from '@/lib/team-identity-settings';
import { getPrismaClientForTenancy } from '@/prisma-client';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { adaptSchema, clientOrHigherAuthTypeSchema, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { jsonResponse, providerSchema } from '../[team_id]/identity/schemas';

export const GET = createSmartRouteHandler({
  metadata: { summary: 'Look up a team sign-in provider by ID', description: 'Returns the display name of a configured team sign-in provider, or null if unavailable.', tags: ['Teams'] },
  request: yupObject({
    auth: yupObject({ type: clientOrHigherAuthTypeSchema, tenancy: adaptSchema.defined() }).defined(),
    query: yupObject({ provider_id: yupString().min(1).max(256).defined() }).defined(),
  }),
  response: jsonResponse(yupObject({ provider: providerSchema.nullable() }).defined()),
  async handler({ auth: { tenancy }, query: { provider_id: providerId } }) {
    const db = await getPrismaClientForTenancy(tenancy);
    const policy = await db.$primary().teamIdentity.findUnique({
      where: { tenancyId_providerId: { tenancyId: tenancy.id, providerId } }, select: { providerFingerprint: true },
    });
    const provider = policy?.providerFingerprint === getOidcFingerprint(tenancy, providerId) ? providerInfo(tenancy, providerId) : null;
    return { statusCode: 200, bodyType: 'json', body: { provider } };
  },
});
