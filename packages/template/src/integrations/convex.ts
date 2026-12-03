import { urlString } from "@hexclave/shared/dist/utils/urls";
import { defaultBaseUrl } from "../lib/hexclave-app/apps/implementations/common";

export function getConvexProvidersConfig(options: {
  baseUrl?: string,
  projectId: string,
  /**
   * The JWT signing algorithm that the project is configured with (Project Settings in the dashboard). This helper
   * can't look it up, so it must be passed explicitly if the project doesn't use the default. Convex only supports
   * ES256 and RS256, so projects that use Convex must be configured with one of these two algorithms.
   *
   * @default "ES256"
   */
  algorithm?: "ES256" | "RS256",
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
