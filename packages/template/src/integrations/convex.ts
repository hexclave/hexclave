import { urlString } from "@hexclave/shared/dist/utils/urls";
import { defaultBaseUrl } from "../lib/hexclave-app/apps/implementations/common";

export function getConvexProvidersConfig(options: {
  baseUrl?: string,
  projectId: string,
  /**
   * Match the signing algorithm in Project Settings. Pass ES384 for new projects with a compatible
   * Convex deployment. Omitting this option preserves ES256 for existing integrations.
   *
   * @default "ES256"
   */
  algorithm?: "ES256" | "ES384" | "RS256",
}) {
  const baseUrl = options.baseUrl || defaultBaseUrl;
  const projectId = options.projectId;
  const algorithm = options.algorithm ?? "ES256";
  return [
    {
      type: "customJwt",
      issuer: new URL(urlString`/api/v1/projects/${projectId}`, baseUrl),
      jwks: new URL(urlString`/api/v1/projects/${projectId}/.well-known/jwks.json`, baseUrl),
      algorithm,
    },
    {
      type: "customJwt",
      issuer: new URL(urlString`/api/v1/projects-anonymous-users/${projectId}`, baseUrl),
      jwks: new URL(urlString`/api/v1/projects/${projectId}/.well-known/jwks.json?include_anonymous=true`, baseUrl),
      algorithm,
    },
  ];
}
