import { getApiUrlForHost, getInboundRequestHost } from "@/lib/request-api-url";
import { ScimError, discoveryResponse, listResponse, scimResponse } from "@/lib/scim/protocol";
import { listOptions, patchedFields, replacementFields, userResource } from "@/lib/scim/users";
import { withScimDirectory } from "@/lib/team-identity";
import { isPrismaError } from "@/prisma-client";
import { isRequestBodyTooLargeError } from "@/server/request-body-limit";
import { captureError } from "@hexclave/shared/dist/utils/errors";
import { isUuid } from "@hexclave/shared/dist/utils/uuids";

type RouteOptions = { params: Promise<Record<string, string | string[]>> };

function parseBody(request: Request, text: string): unknown {
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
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

async function handleScim(request: Request, options: RouteOptions): Promise<Response> {
  const { project_id: projectId, branch_id: branchId, team_id: teamId, path } = await options.params;
  const token = request.headers.get("authorization")?.match(/^Bearer +([\w.~+/-]+=*)$/i)?.[1];
  const unauthorized = new ScimError(401, "A valid directory bearer token is required.");
  if (token == null || typeof projectId !== "string" || typeof branchId !== "string" || typeof teamId !== "string"
    || !isUuid(teamId) || (projectId !== "internal" && !isUuid(projectId)) || branchId.includes("\0")) {
    return unauthorized.response();
  }

  try {
    const method = request.method === "HEAD" ? "GET" : request.method;
    const text = method === "GET" || method === "DELETE" ? "" : await request.text();
    const response = await withScimDirectory({ projectId, branchId, teamId, token }, async (tx, tenancy, removeMember) => {
      if (!Array.isArray(path) || path.length === 0 || path.length > 2) throw new ScimError(404, "Resource not found.");
      const resource = path[0].toLowerCase();
      const id = path.at(1);
      const origin = getApiUrlForHost(getInboundRequestHost(request));
      const baseUrl = `${origin}/api/v1/scim/${encodeURIComponent(projectId)}/${encodeURIComponent(branchId)}/${encodeURIComponent(teamId)}/v2`;
      if (resource !== "users") {
        if (method !== "GET") throw new ScimError(405, "Only GET is supported for discovery.");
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
        if (method !== "POST") throw new ScimError(405, "Use GET or POST on the Users collection.");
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
      if (method !== "PUT" && method !== "PATCH") throw new ScimError(405, "Use GET, PUT, PATCH, or DELETE on a user.");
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
    if (isRequestBodyTooLargeError(error)) return new ScimError(413, "Payload too large.").response();
    captureError("scim-directory-request", error);
    return new ScimError(500, "Unable to complete the directory request.").response();
  }
}

export { handleScim as DELETE, handleScim as GET, handleScim as PATCH, handleScim as POST, handleScim as PUT };
