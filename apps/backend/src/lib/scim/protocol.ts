const core = "urn:ietf:params:scim:schemas:core:2.0";
const messages = "urn:ietf:params:scim:api:messages:2.0";
export const userSchema = `${core}:User`;
export const patchSchema = `${messages}:PatchOp`;
export const maxResults = 100;

export function scimResponse(body: unknown, status = 200, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("cache-control", "no-store");
  if (status === 204) return new Response(null, { status, headers: responseHeaders });
  responseHeaders.set("content-type", "application/scim+json; charset=utf-8");
  return Response.json(body, { status, headers: responseHeaders });
}

export class ScimError extends Error {
  constructor(readonly status: number, detail: string, readonly scimType?: string, readonly allow?: string) {
    super(detail);
  }

  response() {
    const headers = new Headers();
    if (this.status === 401) headers.set("www-authenticate", 'Bearer realm="SCIM"');
    if (this.allow) headers.set("allow", this.allow);
    return scimResponse({
      schemas: [`${messages}:Error`],
      status: String(this.status),
      scimType: this.scimType,
      detail: this.message,
    }, this.status, headers);
  }
}

export function listResponse(resources: unknown[], totalResults: number, startIndex: number) {
  return scimResponse({
    schemas: [`${messages}:ListResponse`],
    totalResults,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  });
}

function attribute(name: string, type: string, description: string) {
  return {
    name, type, description,
    multiValued: false,
    required: name === "userName",
    caseExact: name === "externalId",
    mutability: "readWrite",
    returned: "default",
    uniqueness: name === "userName" || name === "externalId" ? "server" : "none",
  };
}

export function discoveryResponse(baseUrl: string, resource: string, id: string | undefined) {
  if (resource === "serviceproviderconfig" && id == null) {
    return scimResponse({
      schemas: [`${core}:ServiceProviderConfig`],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{
        type: "oauthbearertoken",
        name: "OAuth Bearer Token",
        description: "A directory-specific bearer token in the Authorization header.",
        primary: true,
      }],
      meta: { resourceType: "ServiceProviderConfig", location: `${baseUrl}/ServiceProviderConfig` },
    });
  }

  const description = "A provisioned user in this team directory.";
  if (resource === "resourcetypes" && (id == null || id === "User")) {
    const resourceType = {
      schemas: [`${core}:ResourceType`],
      id: "User",
      name: "User",
      description,
      endpoint: "/Users",
      schema: userSchema,
      meta: { resourceType: "ResourceType", location: `${baseUrl}/ResourceTypes/User` },
    };
    return id == null ? listResponse([resourceType], 1, 1) : scimResponse(resourceType);
  }
  if (resource === "schemas" && (id == null || id === userSchema)) {
    const schema = {
      schemas: [`${core}:Schema`],
      id: userSchema,
      name: "User",
      description,
      attributes: [
        attribute("userName", "string", "Unique login name. Use the verified email for initial SSO enrollment."),
        attribute("externalId", "string", "Identifier assigned by the provisioning client."),
        attribute("displayName", "string", "Name to display for this user."),
        attribute("active", "boolean", "Whether the user may access the team through SSO."),
      ],
      meta: { resourceType: "Schema", location: `${baseUrl}/Schemas/${encodeURIComponent(userSchema)}` },
    };
    return id == null ? listResponse([schema], 1, 1) : scimResponse(schema);
  }
  throw new ScimError(404, "Resource not found.");
}
