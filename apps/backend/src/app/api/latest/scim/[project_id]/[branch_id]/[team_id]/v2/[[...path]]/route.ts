import { getApiUrlForRequest } from "@/lib/request-api-url";
import { ScimError, discoveryResponse, listResponse, scimResponse } from "@/lib/scim/protocol";
import { listOptions, patchedFields, replacementFields, userResource } from "@/lib/scim/users";
import { withScimDirectory } from "@/lib/team-identity";
import { isPrismaError } from "@/prisma-client";
import type { SmartRequest } from "@/route-handlers/smart-request";
import type { SmartResponse } from "@/route-handlers/smart-response";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { yupMixed, yupObject } from "@hexclave/shared/dist/schema-fields";
import { captureError } from "@hexclave/shared/dist/utils/errors";
import { isUuid } from "@hexclave/shared/dist/utils/uuids";

function parseBody(request: SmartRequest, text: string): unknown {
  const mediaType = request.headers["content-type"]?.[0]?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/scim+json" && mediaType !== "application/json") {
    throw new ScimError(415, "Expected application/scim+json or application/json.");
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new ScimError(400, "Invalid JSON body.", "invalidSyntax");
    throw error;
  }
}

async function handleScim(request: SmartRequest): Promise<Response> {
  const { project_id: projectId, branch_id: branchId, team_id: teamId } = request.params;
  // Catch-all segments arrive as arrays, unlike ordinary SmartRequest params.
  const path: unknown = request.params.path;
  const token = request.headers.authorization?.[0]?.match(/^Bearer +([\w.~+/-]+=*)$/i)?.[1];
  const unauthorized = new ScimError(401, "A valid directory bearer token is required.");
  if (token == null || typeof projectId !== "string" || typeof branchId !== "string" || typeof teamId !== "string"
    || !isUuid(teamId) || (projectId !== "internal" && !isUuid(projectId)) || branchId.includes("\0")) {
    return unauthorized.response();
  }

  try {
    const method = request.method === "HEAD" ? "GET" : request.method;
    const text = method === "GET" || method === "DELETE" ? "" : new TextDecoder().decode(request.bodyBuffer);
    const response = await withScimDirectory({ projectId, branchId, teamId, token }, async (tx, tenancy, removeMember) => {
      if (!Array.isArray(path) || path.length === 0 || path.length > 2 || !path.every(segment => typeof segment === "string")) throw new ScimError(404, "Resource not found.");
      const resource = path[0].toLowerCase();
      const id = path.at(1);
      const origin = getApiUrlForRequest(request);
      const baseUrl = `${origin}/api/v1/scim/${encodeURIComponent(projectId)}/${encodeURIComponent(branchId)}/${encodeURIComponent(teamId)}/v2`;
      if (resource !== "users") {
        if (method !== "GET") throw new ScimError(405, "Only GET is supported for discovery.", undefined, "GET, HEAD");
        return discoveryResponse(baseUrl, resource, id);
      }

      const directory = { tenancyId: tenancy.id, teamId };
      const users = tx.teamDirectoryUser;
      if (id == null) {
        if (method === "GET") {
          const { filter, count, startIndex } = listOptions(new URL(request.url).searchParams);
          const where = { ...directory, ...filter };
          const totalResults = await users.count({ where });
          const rows = count === 0 || startIndex > totalResults ? [] : await users.findMany({
            where, orderBy: [{ createdAt: "asc" }, { id: "asc" }], skip: startIndex - 1, take: count,
          });
          return listResponse(rows.map(row => userResource(row, baseUrl)), totalResults, startIndex);
        }
        if (method !== "POST") throw new ScimError(405, "Use GET or POST on the Users collection.", undefined, "GET, HEAD, POST");
        const fields = replacementFields(parseBody(request, text));
        const user = await users.create({ data: { ...directory, ...fields } });
        const body = userResource(user, baseUrl);
        return scimResponse(body, 201, { location: body.meta.location });
      }

      if (!isUuid(id)) throw new ScimError(404, "User not found.");
      const where = { tenancyId_teamId_id: { ...directory, id } };
      const current = await users.findUnique({ where });
      if (current == null) throw new ScimError(404, "User not found.");
      if (method === "GET") return scimResponse(userResource(current, baseUrl));
      if (method === "DELETE") {
        if (current.projectUserId != null) await removeMember(current.projectUserId);
        await users.delete({ where });
        return scimResponse(null, 204);
      }
      if (method !== "PUT" && method !== "PATCH") throw new ScimError(405, "Use GET, PUT, PATCH, or DELETE on a user.", undefined, "GET, HEAD, PUT, PATCH, DELETE");
      const body = parseBody(request, text);
      const data = method === "PUT" ? replacementFields(body, current.active) : patchedFields(body, current);
      const unchanged = current.userName === data.userName && current.externalId === data.externalId
        && current.displayName === data.displayName && current.active === data.active;
      const updated = unchanged ? current : await users.update({ where, data });
      if (!updated.active && updated.projectUserId != null) {
        await removeMember(updated.projectUserId);
      }
      return scimResponse(userResource(updated, baseUrl));
    });
    return response ?? unauthorized.response();
  } catch (error) {
    if (error instanceof ScimError) return error.response();
    if (isPrismaError(error, "UNIQUE_CONSTRAINT_VIOLATION")) {
      return new ScimError(409, "The userName or externalId is already in use.", "uniqueness").response();
    }
    if (isPrismaError(error, "DEPENDENT_RECORD_NOT_FOUND")) return new ScimError(404, "User not found.").response();
    captureError("scim-directory-request", error);
    return new ScimError(500, "Unable to complete the directory request.").response();
  }
}

const scim = createSmartRouteHandler({
  // SCIM has its own discovery schemas and media type, outside the SDK OpenAPI contract.
  metadata: { summary: "SCIM 2.0 provisioning and discovery", hidden: true },
  rawBody: { onTooLarge: () => new ScimError(413, "Payload too large.").response() },
  request: yupObject({}),
  response: yupMixed<SmartResponse>().defined(),
  async handler(_, request) {
    const body = await handleScim(request);
    return { statusCode: body.status, bodyType: "response", body };
  },
});

export { scim as DELETE, scim as GET, scim as PATCH, scim as POST, scim as PUT };
