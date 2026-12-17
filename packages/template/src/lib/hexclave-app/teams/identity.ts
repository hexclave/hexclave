import { yupArray, yupBoolean, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { urlString } from "@hexclave/shared/dist/utils/urls";
import type * as yup from "yup";
import type { HexclaveClientApp } from "../apps/interfaces/client-app";
import type { TokenStoreInit } from "../common";

export type TeamSsoProvider = {
  id: string,
  displayName: string,
};

type TeamIdentityPolicy = {
  providerId: string | null,
  requireSso: boolean,
  autoJoin: boolean,
  defaultPermissionIds: string[],
};

type VersionCheck = { expectedVersion: string };

export type TeamIdentityUpdateOptions = TeamIdentityPolicy & VersionCheck & (
  | { confirmProviderChange?: false, expectedProviderFingerprint?: never }
  | { confirmProviderChange: true, expectedProviderFingerprint: string }
);

export type TeamIdentity = TeamIdentityPolicy & {
  version: string,
  providerChanged: boolean,
  providerReview: { issuerUrl: string, clientId: string, fingerprint: string } | null,
  scimEnabled: boolean,
  scimBaseUrl: string,
  availableProviders: TeamSsoProvider[],
  availablePermissionIds: string[],
};

export type TeamIdentityAccess = {
  allowed: boolean,
  providerId: string | null,
  requireSso: boolean,
  ssoVerified: boolean,
};

type AccessOptions = { tokenStore?: TokenStoreInit<true> };

export type TeamIdentityMethods = {
  getIdentity(): Promise<TeamIdentity>,
  updateIdentity(options: TeamIdentityUpdateOptions): Promise<TeamIdentity>,
  rotateScimToken(options: VersionCheck): Promise<{ token: string, version: string }>,
  disableScim(options: VersionCheck): Promise<{ version: string }>,
  getIdentityAccess(options?: AccessOptions): Promise<TeamIdentityAccess>,
  /** Browser only. Starts an interactive redirect to the assigned provider. */
  signInWithSso(options?: { returnTo?: string }): Promise<void>,
};

const providerSchema = yupObject({
  id: yupString().defined().nonEmpty(),
  display_name: yupString().defined(),
}).defined();

const identitySchema = yupObject({
  version: yupString().defined().nonEmpty(),
  provider_id: yupString().nullable().defined(),
  provider_changed: yupBoolean().defined(),
  provider_review: yupObject({
    issuer_url: yupString().defined(),
    client_id: yupString().defined(),
    fingerprint: yupString().defined(),
  }).nullable().defined(),
  require_sso: yupBoolean().defined(),
  auto_join: yupBoolean().defined(),
  default_permission_ids: yupArray(yupString().defined()).defined(),
  scim_enabled: yupBoolean().defined(),
  scim_base_url: yupString().defined().nonEmpty(),
  available_providers: yupArray(providerSchema).defined(),
  available_permission_ids: yupArray(yupString().defined()).defined(),
}).defined();

const accessSchema = yupObject({
  allowed: yupBoolean().defined(),
  provider_id: yupString().nullable().defined(),
  require_sso: yupBoolean().defined(),
  sso_verified: yupBoolean().defined(),
}).defined();

function providerFromResponse(provider: yup.InferType<typeof providerSchema>): TeamSsoProvider {
  return { id: provider.id, displayName: provider.display_name };
}

export async function readTeamSsoProvider(response: Response): Promise<TeamSsoProvider | null> {
  const { provider } = yupObject({ provider: providerSchema.nullable() }).defined().validateSync(await response.json(), { strict: true });
  return provider === null ? null : providerFromResponse(provider);
}

async function readIdentity(response: Response): Promise<TeamIdentity> {
  const data = identitySchema.validateSync(await response.json(), { strict: true });
  return {
    version: data.version,
    providerId: data.provider_id,
    providerChanged: data.provider_changed,
    providerReview: data.provider_review == null ? null : {
      issuerUrl: data.provider_review.issuer_url,
      clientId: data.provider_review.client_id,
      fingerprint: data.provider_review.fingerprint,
    },
    requireSso: data.require_sso,
    autoJoin: data.auto_join,
    defaultPermissionIds: data.default_permission_ids,
    scimEnabled: data.scim_enabled,
    scimBaseUrl: data.scim_base_url,
    availableProviders: data.available_providers.map(providerFromResponse),
    availablePermissionIds: data.available_permission_ids,
  };
}

function readScimVersion(body: unknown): string {
  if (typeof body !== "object" || body === null || !("version" in body) || typeof body.version !== "string" || !body.version) {
    throw new Error("The server did not return an identity version.");
  }
  return body.version;
}

export function createTeamIdentityMethods(
  teamId: string,
  request: (path: string, init: RequestInit, access?: AccessOptions) => Promise<Response>,
  app: Pick<HexclaveClientApp, "getTeamSsoProvider" | "signInWithOAuth">,
): TeamIdentityMethods {
  const path = urlString`/teams/${teamId}/identity`;
  const tokenPath = ({ expectedVersion }: VersionCheck) => `${path}/scim-token?expected_version=${encodeURIComponent(expectedVersion)}`;

  async function getIdentityAccess(options: AccessOptions = {}): Promise<TeamIdentityAccess> {
    const response = await request(`${path}/access`, { method: "GET" }, options);
    const data = accessSchema.validateSync(await response.json(), { strict: true });
    return { allowed: data.allowed, providerId: data.provider_id, requireSso: data.require_sso, ssoVerified: data.sso_verified };
  }

  return {
    async getIdentity() {
      return await readIdentity(await request(path, { method: "GET" }));
    },
    async updateIdentity(options) {
      return await readIdentity(await request(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expected_version: options.expectedVersion,
          provider_id: options.providerId,
          confirm_provider_change: options.confirmProviderChange,
          expected_provider_fingerprint: options.expectedProviderFingerprint,
          require_sso: options.requireSso,
          auto_join: options.autoJoin,
          default_permission_ids: options.defaultPermissionIds,
        }),
      }));
    },
    async rotateScimToken(options) {
      const response = await request(tokenPath(options), { method: "POST" });
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null || !("token" in body) || typeof body.token !== "string" || !body.token) {
        throw new Error("The server did not return a SCIM token.");
      }
      return { token: body.token, version: readScimVersion(body) };
    },
    async disableScim(options) {
      const response = await request(tokenPath(options), { method: "DELETE" });
      return { version: readScimVersion(await response.json()) };
    },
    getIdentityAccess,
    async signInWithSso(options) {
      const { providerId } = await getIdentityAccess();
      if (providerId === null || (await app.getTeamSsoProvider(providerId))?.id !== providerId) {
        throw new Error("This team has no active SSO provider.");
      }
      await app.signInWithOAuth(providerId, options);
    },
  };
}
