import { getApiUrlForRequest } from '@/lib/request-api-url';
import { teamIdentitySettings } from '@/lib/team-identity-settings';
import { createSmartRouteHandler } from '@/route-handlers/smart-route-handler';
import { yupArray, yupBoolean, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import { identityRequest, jsonResponse, providerSchema } from './schemas';

const policy = yupObject({
  provider_id: yupString().min(1).max(256).nullable().defined().meta({ openapiField: { exampleValue: 'YOUR_PROVIDER_ID', requiredWhenNullable: true } }),
  require_sso: yupBoolean().defined().meta({ openapiField: { exampleValue: false } }),
  auto_join: yupBoolean().defined().meta({ openapiField: { exampleValue: false } }),
  default_permission_ids: yupArray(yupString().min(1).max(255).defined()).max(100).defined().meta({ openapiField: { exampleValue: [] } }),
}).defined();
const response = jsonResponse(policy.shape({
  version: yupString().defined(),
  provider_changed: yupBoolean().defined(),
  provider_review: yupObject({
    issuer_url: yupString().defined(),
    client_id: yupString().defined(),
    fingerprint: yupString().defined(),
  }).nullable().defined().meta({ openapiField: { requiredWhenNullable: true } }),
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
  metadata: {
    summary: 'Configure team authentication and provisioning',
    description: 'Updates team enrollment defaults and access policy. Read GET /teams/{team_id}/identity and replace YOUR_VERSION with its version. A stale expected_version returns 409; reload and review before retrying. To assign the first provider or switch providers, project administrators and server callers replace YOUR_PROVIDER_ID with the intended id from available_providers. To preserve the assignment, copy provider_id from GET. Clients must preserve it, including null for an unconfigured team. '
      + 'To keep an assigned provider when provider_changed is true, an administrator or server caller must review issuer_url and client_id in the GET response’s provider_review, then send confirm_provider_change: true and expected_provider_fingerprint equal to that same provider_review.fingerprint. Omit both fields otherwise. An unavailable provider cannot be reapproved. Missing or stale confirmation returns 409; fetch and review again before retrying. Reapproval resets team SSO grants, deletes the SCIM directory, and revokes the SCIM token and membership keys. '
      + 'When provider_id is null, the same request must set require_sso to false, auto_join to false, and default_permission_ids to []. On a configured team, only project administrators and server callers can disconnect the provider this way. Disconnecting deletes the SCIM directory and revokes membership keys.',
    tags: ['Teams'],
  },
  request: identityRequest.shape({ body: policy.shape({
    expected_version: yupString().min(1).max(64).defined().meta({ openapiField: { exampleValue: 'YOUR_VERSION' } }),
    confirm_provider_change: yupBoolean().optional(),
    expected_provider_fingerprint: yupString().max(64).optional(),
  }) }),
  response,
  async handler({ auth, params, body }, fullReq) {
    const settings = await teamIdentitySettings(auth, params.team_id, getApiUrlForRequest(fullReq), body);
    return { statusCode: 200, bodyType: 'json', body: settings };
  },
});
