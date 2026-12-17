import type { TeamDirectoryUser } from "@/generated/prisma/client";
import { isUuid } from "@hexclave/shared/dist/utils/uuids";
import { ScimError, maxResults, patchSchema, userSchema } from "./protocol";

type UserFields = Pick<TeamDirectoryUser, "userName" | "externalId" | "displayName" | "active">;

export function userResource(user: TeamDirectoryUser, baseUrl: string) {
  return {
    schemas: [userSchema],
    id: user.id,
    userName: user.userName,
    externalId: user.externalId ?? undefined,
    displayName: user.displayName ?? undefined,
    active: user.active,
    meta: {
      resourceType: "User",
      created: user.createdAt.toISOString(),
      lastModified: user.updatedAt.toISOString(),
      location: `${baseUrl}/Users/${encodeURIComponent(user.id)}`,
    },
  };
}

function attributes(value: unknown, schema?: string) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw new ScimError(400, "Expected a JSON object.", "invalidSyntax");
  }
  const fields = new Map<string, unknown>();
  for (const [key, entry] of Object.entries(value)) {
    const name = key.toLowerCase();
    if (fields.has(name)) throw new ScimError(400, "Duplicate attribute.", "invalidSyntax");
    fields.set(name, entry);
  }
  if (schema != null && fields.has("schemas")) {
    const schemas = fields.get("schemas");
    if (!Array.isArray(schemas) || !schemas.includes(schema) || !schemas.every(item => typeof item === "string")) {
      throw new ScimError(400, "Unexpected resource schema.", "invalidSyntax");
    }
  }
  return fields;
}

function validText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(value);
}

function userName(value: unknown) {
  if (!validText(value) || value.trim() === "") {
    throw new ScimError(400, "A non-empty userName is required.", "invalidValue");
  }
  return value.trim().toLowerCase();
}

function optionalText(value: unknown) {
  if (value == null || value === "") return null;
  if (!validText(value)) throw new ScimError(400, "Expected a string of at most 512 characters.", "invalidValue");
  return value;
}

function active(value: unknown) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  throw new ScimError(400, "active must be a boolean.", "invalidValue");
}

export function replacementFields(body: unknown, defaultActive = true): UserFields {
  const fields = attributes(body, userSchema);
  return {
    userName: userName(fields.get("username")),
    externalId: optionalText(fields.get("externalid")),
    displayName: optionalText(fields.get("displayname")),
    active: fields.has("active") ? active(fields.get("active")) : defaultActive,
  };
}

function userAttribute(path: string) {
  const prefix = `${userSchema.toLowerCase()}:`;
  const name = path.toLowerCase();
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

function applyAttribute(fields: UserFields, path: string, value: unknown, remove: boolean) {
  switch (userAttribute(path)) {
    case "username": {
      if (remove) throw new ScimError(400, "Cannot remove userName.", "mutability");
      fields.userName = userName(value);
      break;
    }
    case "active": {
      if (remove) throw new ScimError(400, "Cannot remove active.", "mutability");
      fields.active = active(value);
      break;
    }
    case "displayname": {
      fields.displayName = remove ? null : optionalText(value);
      break;
    }
    case "externalid": {
      fields.externalId = remove ? null : optionalText(value);
      break;
    }
    case "id":
    case "meta": {
      throw new ScimError(400, "Read-only attribute.", "mutability");
    }
    default: {
      throw new ScimError(400, "Unsupported attribute path.", "invalidPath");
    }
  }
}

export function patchedFields(body: unknown, current: UserFields): UserFields {
  const operations = attributes(body, patchSchema).get("operations");
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > 100) {
    throw new ScimError(400, "Expected 1 to 100 patch operations.", "invalidSyntax");
  }
  const { userName, active, displayName, externalId } = current;
  const fields = { userName, active, displayName, externalId };
  for (const operation of operations) {
    const changes = attributes(operation);
    const op = changes.get("op");
    if (typeof op !== "string" || !/^(add|replace|remove)$/i.test(op)) {
      throw new ScimError(400, "Expected add, replace, or remove.", "invalidSyntax");
    }
    const remove = op.toLowerCase() === "remove";
    const path = changes.get("path");
    const value = changes.get("value");
    if (!remove && value === undefined) throw new ScimError(400, "Patch value required.", "invalidValue");
    if (path === undefined && !remove) {
      const values = attributes(value);
      if (values.size === 0) throw new ScimError(400, "Expected attributes to update.", "invalidValue");
      for (const [name, entry] of values) applyAttribute(fields, name, entry, false);
    } else {
      if (typeof path !== "string") throw new ScimError(400, "Patch path required.", "invalidPath");
      applyAttribute(fields, path, value, remove);
    }
  }
  return fields;
}

function userFilter(filter: string | null) {
  if (filter == null) return {};
  const invalidFilter = new ScimError(400, "Expected an equality filter on userName, externalId, id, or active.", "invalidFilter");
  if (filter.length > 4096) throw invalidFilter;
  const match = /^(\S+)\s+eq\s+(.+)$/i.exec(filter.trim());
  if (match == null) throw invalidFilter;
  const name = userAttribute(match[1]);
  let value: unknown;
  try {
    value = JSON.parse(match[2]);
  } catch (error) {
    if (error instanceof SyntaxError) throw invalidFilter;
    throw error;
  }
  if (name === "active" && typeof value === "boolean") return { active: value };
  if (!validText(value)) throw invalidFilter;
  switch (name) {
    case "username": {
      return { userName: value.trim().toLowerCase() };
    }
    case "externalid": {
      return { externalId: value };
    }
    case "id": {
      return { id: isUuid(value) ? value : { in: [] } };
    }
    default: {
      throw invalidFilter;
    }
  }
}

export function listOptions(query: URLSearchParams) {
  function integer(name: string, fallback: number) {
    const value = query.get(name);
    if (value == null) return fallback;
    if (!/^-?\d+$/.test(value) || Math.abs(Number(value)) > 2147483647) {
      throw new ScimError(400, "Expected an integer pagination parameter.", "invalidValue");
    }
    return Number(value);
  }
  if (query.getAll("filter").length > 1) throw new ScimError(400, "Only one filter is allowed.", "invalidFilter");
  return {
    filter: userFilter(query.get("filter")),
    startIndex: Math.max(1, integer("startIndex", 1)),
    count: Math.min(maxResults, Math.max(0, integer("count", maxResults))),
  };
}
