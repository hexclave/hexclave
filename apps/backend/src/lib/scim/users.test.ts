import { describe, expect, it } from "vitest";
import { ScimError, maxResults, patchSchema, userSchema } from "./protocol";
import { listOptions, patchedFields, replacementFields } from "./users";

describe("SCIM user input", () => {
  const current = {
    userName: "first@example.com", active: true, displayName: "First", externalId: "First-ID",
    projectUserId: "bound-account", subject: "bound-subject", teamId: "bound-team",
  };

  it("only returns directory-editable attributes and preserves disabled state on PUT", () => {
    expect(replacementFields({
      schemas: [userSchema], UserName: "  EXAMPLE@Example.com ", externalId: "MixedCase",
      projectUserId: "another-account", subject: "another-subject", teamId: "another-team",
    }, false)).toEqual({ userName: "example@example.com", active: false, externalId: "MixedCase", displayName: null });
  });

  it("applies operations in order without copying bindings, including string booleans and pathless changes", () => {
    const fields = patchedFields({
      schemas: [patchSchema],
      Operations: [
        { op: "Replace", path: `${userSchema}:active`, value: "False" },
        { op: "add", value: { userName: "New@EXAMPLE.COM", displayName: "New" } },
        { op: "replace", path: "displayName", value: "Final" },
        { op: "REMOVE", path: "externalId" },
      ],
    }, current);
    expect(fields).toEqual({ userName: "new@example.com", active: false, externalId: null, displayName: "Final" });
    expect(current.active).toBe(true);
  });

  it.each([
    { op: "replace", path: "subject", value: "other" },
    { op: "add", value: { projectUserId: "other" } },
    { op: "replace", path: "active", value: 1 },
    { op: "remove", path: "userName" },
    { op: "replace", path: "externalId", value: "bad\0id" },
    { op: "replace", path: "id", value: "other" },
    { op: "remove" },
  ])("rejects invalid operations atomically: %j", operation => {
    expect(() => patchedFields({ Operations: [
      { op: "replace", path: "active", value: false }, operation,
    ] }, current)).toThrow(ScimError);
    expect(current.active).toBe(true);
  });

  it.each([
    { userName: " " }, { userName: "valid", active: null }, { userName: ["wrong"] },
    { userName: "valid", USERNAME: "other" }, { userName: "valid", schemas: [patchSchema] },
    { userName: "valid", externalId: "x".repeat(513) },
  ])("rejects invalid user fields: %j", body => {
    expect(() => replacementFields(body)).toThrow(ScimError);
  });
});

describe("SCIM searches", () => {
  it.each(['userName eq "A@EXAMPLE.COM"', 'externalId eq "CaseSensitive"', 'active eq false', 'id eq "not-a-uuid"'])("accepts the core User schema prefix for %s", filter => {
    const qualified = `${userSchema.toUpperCase()}:${filter}`;
    expect(listOptions(new URLSearchParams({ filter: qualified }))).toEqual(listOptions(new URLSearchParams({ filter })));
  });

  it("keeps filters literal, including escaped quotes and SQL wildcard characters", () => {
    const filter = 'EXTERNALID EQ "Name_\\"%"';
    expect(listOptions(new URLSearchParams({ filter })).filter).toEqual({ externalId: 'Name_"%' });
    expect(listOptions(new URLSearchParams({ filter: 'UserName eq "A@EXAMPLE.COM"' })).filter).toEqual({ userName: "a@example.com" });
    expect(listOptions(new URLSearchParams({ filter: "active eq false" })).filter).toEqual({ active: false });
    expect(listOptions(new URLSearchParams({ filter: 'id eq "not-a-uuid"' })).filter).toEqual({ id: { in: [] } });
  });

  it.each([
    'urn:unknown:User:userName eq "a"', '', 'userName co "@"', 'userName eq "one" or userName eq "two"', 'userName eq {"not":""}',
    'subject eq "private"', 'teamId eq "other"', 'externalId eq "bad\\u0000value"', 'userName eq "unterminated',
  ])("does not fall back to a full listing for invalid filter %s", filter => {
    expect(() => listOptions(new URLSearchParams({ filter }))).toThrow(expect.objectContaining({ status: 400, scimType: "invalidFilter" }));
  });

  it("uses one-based pagination and caps the page size", () => {
    expect(listOptions(new URLSearchParams("startIndex=0&count=-1"))).toEqual({ filter: {}, startIndex: 1, count: 0 });
    expect(listOptions(new URLSearchParams("startIndex=8&count=9999"))).toEqual({ filter: {}, startIndex: 8, count: maxResults });
    expect(() => listOptions(new URLSearchParams("count=2.5"))).toThrow(ScimError);
    expect(() => listOptions(new URLSearchParams("filter=&filter="))).toThrow(ScimError);
  });
});
