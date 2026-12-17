import { sendInternalAdminRequest } from "@/lib/hexclave-app-internals";
import { yupArray, yupBoolean, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import type { InferType } from "yup";

const versionSchema = yupObject({ version: yupString().defined().nonEmpty() }).defined();
const identitySchema = versionSchema.shape({
  provider_id: yupString().nullable().defined(),
  provider_changed: yupBoolean().defined(),
  provider_review: yupObject({
    issuer_url: yupString().defined().nonEmpty(),
    client_id: yupString().defined().nonEmpty(),
    fingerprint: yupString().defined().nonEmpty(),
  }).nullable().defined(),
  require_sso: yupBoolean().defined(),
  auto_join: yupBoolean().defined(),
  default_permission_ids: yupArray(yupString().defined()).defined(),
  scim_enabled: yupBoolean().defined(),
  scim_base_url: yupString().defined().nonEmpty(),
  available_permission_ids: yupArray(yupString().defined()).defined(),
  available_providers: yupArray(yupObject({
    id: yupString().defined().nonEmpty(),
    display_name: yupString().defined(),
  }).defined()).defined(),
}).defined();

const tokenSchema = versionSchema.shape({ token: yupString().defined().nonEmpty() });

export type TeamIdentity = InferType<typeof identitySchema>;

export function identityPolicy({ provider_id, require_sso, auto_join, default_permission_ids }: TeamIdentity) {
  return { provider_id, require_sso, auto_join, default_permission_ids };
}

async function identityErrorDetail(response: Response) {
  if (response.status < 400 || response.status >= 500) return "";
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const body = (await response.text()).trim();
  if (type === "application/json" || type?.endsWith("+json") || body.startsWith("{")) {
    try {
      const error: unknown = JSON.parse(body);
      if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
        return error.message.trim();
      }
    } catch {
      // Malformed responses use the same fallback as gateway errors.
    }
    return "";
  }
  return type === "text/plain" && !/^[<\[]/.test(body) ? body : "";
}

export function teamIdentityApi(adminApp: object, teamId: string) {
  const path = `/teams/${encodeURIComponent(teamId)}/identity`;
  const tokenPath = (version: string) => `${path}/scim-token?expected_version=${encodeURIComponent(version)}`;

  async function request(url: string, options: RequestInit) {
    const response = await sendInternalAdminRequest(adminApp, url, options);
    if (!response.ok) {
      const detail = await identityErrorDetail(response);
      const fallback = response.status === 409
        ? "Team identity settings may have changed, or the provider may already belong to another team."
        : "Could not confirm this change. Refresh to check the current team settings before retrying.";
      throw new Error(detail || fallback, { cause: response });
    }
    return response;
  }

  return {
    async load() {
      const response = await request(path, { method: "GET" });
      return await identitySchema.validate(await response.json(), { strict: true });
    },
    async save(policy: ReturnType<typeof identityPolicy>, review: TeamIdentity["provider_review"], version: string) {
      const changes = policy.provider_id == null
        ? { provider_id: null, require_sso: false, auto_join: false, default_permission_ids: [] }
        : { ...policy, ...(review != null && { confirm_provider_change: true, expected_provider_fingerprint: review.fingerprint }) };
      const response = await request(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...changes, expected_version: version }),
      });
      return await identitySchema.validate(await response.json(), { strict: true });
    },
    async issueToken(version: string) {
      const response = await request(tokenPath(version), { method: "POST" });
      return await tokenSchema.validate(await response.json(), { strict: true });
    },
    async revokeToken(version: string) {
      const response = await request(tokenPath(version), { method: "DELETE" });
      return await versionSchema.validate(await response.json(), { strict: true });
    },
  };
}
