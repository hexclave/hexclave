import { getApiUrlForRequest } from '@/lib/request-api-url';
import { teamIdentitySettings } from '@/lib/team-identity-settings';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { yupArray, yupBoolean, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { identityRequest, jsonResponse, providerSchema } from './schemas';

const policy = yupObject({
  provider_id: yupString().min(1).max(256).nullable().defined().meta({ openapiField: { exampleValue: 'YOUR_PROVIDER_ID' } }),
  require_sso: yupBoolean().defined().meta({ openapiField: { exampleValue: false } }),
  auto_join: yupBoolean().defined().meta({ openapiField: { exampleValue: false } }),
  default_permission_ids: yupArray(yupString().min(1).max(255).defined()).max(100).defined().meta({ openapiField: { exampleValue: [] } }),
}).defined();
const response = jsonResponse(policy.shape({
  provider_changed: yupBoolean().defined(),
  available_permission_ids: yupArray(yupString().defined()).defined(),
  available_providers: yupArray(providerSchema).defined(),
  scim_enabled: yupBoolean().defined(),
  scim_base_url: yupString().defined(),
}));

export const GET = createSmartRouteHandler({
  metadata: { summary: 'Read team authentication and provisioning settings', description: 'Returns the assigned sign-in provider and enrollment policy, without the SCIM credential.', tags: ['Teams'] },
  request: identityRequest,
  response,
  async handler({ auth, params }, fullReq) {
    const body = await teamIdentitySettings(auth, params.team_id, getApiUrlForRequest(fullReq));
    return { statusCode: 200, bodyType: 'json', body };
  },
});

export const PUT = createSmartRouteHandler({
  metadata: { summary: 'Configure team authentication and provisioning', description: 'Updates team enrollment defaults and access policy. Replace YOUR_PROVIDER_ID with the provider_id from GET /teams/{team_id}/identity. Clients must keep that value, including null for an unconfigured team. Only project administrators and server callers can assign a custom OIDC provider already enabled for sign-in on this project. When provider_id is null, the same request must set require_sso to false, auto_join to false, and default_permission_ids to []. On a configured team, only project administrators and server callers can disconnect the provider this way. Disconnecting deletes the SCIM directory and revokes membership keys.', tags: ['Teams'] },
  request: identityRequest.shape({ body: policy.shape({ confirm_provider_change: yupBoolean().optional() }) }),
  response,
  async handler({ auth, params, body }, fullReq) {
    const settings = await teamIdentitySettings(auth, params.team_id, getApiUrlForRequest(fullReq), body);
    return { statusCode: 200, bodyType: 'json', body: settings };
  },
});
