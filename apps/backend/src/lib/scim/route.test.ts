import { DELETE, GET, PATCH, POST } from "@/app/api/latest/scim/[project_id]/[branch_id]/[team_id]/v2/[[...path]]/route";
import { beforeEach, expect, it, vi } from "vitest";

const { withScimDirectory, removeManagedMembership } = vi.hoisted(() => ({
  withScimDirectory: vi.fn(), removeManagedMembership: vi.fn(),
}));
vi.mock("@/app/api/latest/users/crud", () => ({}));
vi.mock("@/lib/internal-api-keys", () => ({}));
vi.mock("@/lib/projects", () => ({}));
vi.mock("@/lib/tenancies", () => ({ DEFAULT_BRANCH_ID: "main" }));
vi.mock("@/lib/tokens", () => ({}));
vi.mock("@/lib/workflows/run-token", () => ({}));
vi.mock("@/lib/team-identity", () => ({ withScimDirectory }));
vi.mock("@/prisma-client", () => ({ isPrismaError: () => false }));

const projectId = "af000000-0000-4000-a000-000000000001";
const teamId = "af000000-0000-4000-a000-000000000002";
const userId = "af000000-0000-4000-a000-000000000003";
const tenancy = { id: "tenancy" };
const current = {
  id: userId, tenancyId: tenancy.id, teamId, projectUserId: "bound", subject: "sub",
  userName: "bound@example.com", displayName: null, externalId: null, active: true,
  createdAt: new Date(), updatedAt: new Date(),
};
const tx = { teamDirectoryUser: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() } };
const headers = { host: "api.hexclave.com", authorization: "Bearer test-token", "content-type": "application/scim+json" };
const url = `https://api.hexclave.com/api/v1/scim/${projectId}/test%2Fbranch/${teamId}/v2/Users`;
function options(...path: string[]) {
  return { params: Promise.resolve({ project_id: projectId, branch_id: "test/branch", team_id: teamId, path }) };
}

type DirectoryCallback = (transaction: typeof tx, tenant: typeof tenancy, removeMember: typeof removeManagedMembership) => Promise<Response>;
beforeEach(() => {
  vi.clearAllMocks();
  withScimDirectory.mockImplementation(async (_scope: unknown, callback: DirectoryCallback) => await callback(tx, tenancy, removeManagedMembership));
});

it("requires a bearer token and validates it before exposing payload errors", async () => {
  const missing = await GET(new Request(url), options("Users"));
  expect(missing.status).toBe(401);
  expect(withScimDirectory).not.toHaveBeenCalled();
  withScimDirectory.mockResolvedValueOnce(null);
  const invalid = await POST(new Request(url, { method: "POST", headers, body: "bad JSON" }), options("Users"));
  expect(invalid.status).toBe(401);
  expect(withScimDirectory).toHaveBeenCalledWith({ projectId, teamId, branchId: "test/branch", token: "test-token" }, expect.any(Function));
});

it.each(["application/scim+json", "application/json; charset=utf-8", "text/plain"])("returns SCIM errors for malformed %s requests", async mediaType => {
  const response = await POST(new Request(url, {
    method: "POST", headers: { ...headers, "content-type": mediaType }, body: "bad JSON",
  }), options("Users"));
  expect(response.status).toBe(mediaType === "text/plain" ? 415 : 400);
  expect(response.headers.get("content-type")).toContain("application/scim+json");
  expect(await response.json()).toMatchObject({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: String(response.status) });
});

it("replays the body on transaction retries and keeps deactivation idempotent without touching the binding", async () => {
  withScimDirectory.mockImplementationOnce(async (_scope: unknown, callback: DirectoryCallback) => {
    await callback(tx, tenancy, removeManagedMembership);
    return await callback(tx, tenancy, removeManagedMembership);
  });
  const disabled = { ...current, active: false };
  tx.teamDirectoryUser.findUnique.mockResolvedValueOnce(current).mockResolvedValueOnce(current).mockResolvedValueOnce(disabled);
  tx.teamDirectoryUser.update.mockResolvedValue(disabled);
  const where = { tenancyId_teamId_id: { tenancyId: tenancy.id, teamId, id: userId } };
  const deactivate = async () => await PATCH(new Request(`${url}/${userId}`, {
    method: "PATCH", headers, body: JSON.stringify({ Operations: [{ op: "replace", path: "active", value: false }] }),
  }), options("Users", userId));
  const response = await deactivate();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id: userId, active: false, meta: { location: `${url}/${userId}` } });
  expect(tx.teamDirectoryUser.findUnique).toHaveBeenCalledWith({ where });
  expect(tx.teamDirectoryUser.update).toHaveBeenCalledWith({
    where, data: { userName: current.userName, externalId: null, displayName: null, active: false },
  });
  expect(removeManagedMembership).toHaveBeenCalledWith(current.projectUserId);
  expect((await deactivate()).status).toBe(200);
  expect(tx.teamDirectoryUser.update).toHaveBeenCalledTimes(2);
});

it("keeps ingress size errors in SCIM format", async () => {
  const request = new Request(url, { method: "POST", headers, body: "{}" });
  vi.spyOn(request, "arrayBuffer").mockRejectedValueOnce({ code: "ERR_BODY_TOO_LARGE" });
  const response = await POST(request, options("Users"));
  expect(response.status).toBe(413);
  expect(response.headers.get("x-hexclave-request-id")).toBeTruthy();
  expect(response.headers.get("x-stack-request-id")).toBe(response.headers.get("x-hexclave-request-id"));
  expect(response.headers.get("content-type")).toContain("application/scim+json");
  expect(await response.json()).toMatchObject({ status: "413" });
  expect(withScimDirectory).not.toHaveBeenCalled();
});

it("returns an empty 204 with a request ID after deleting a bound user", async () => {
  tx.teamDirectoryUser.findUnique.mockResolvedValueOnce(current);
  const response = await DELETE(new Request(`${url}/${userId}`, { method: "DELETE", headers }), options("Users", userId));
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
  expect(response.headers.get("x-hexclave-request-id")).toBeTruthy();
  expect(removeManagedMembership).toHaveBeenCalledWith(current.projectUserId);
  expect(tx.teamDirectoryUser.delete).toHaveBeenCalledOnce();
});

it.each([
  ["Schemas", "GET, HEAD"],
  ["Users", "GET, HEAD, POST"],
  [`Users/${userId}`, "GET, HEAD, PUT, PATCH, DELETE"],
])("advertises allowed methods for %s", async (path, allow) => {
  tx.teamDirectoryUser.findUnique.mockResolvedValue(current);
  const method = path === "Users" ? "PATCH" : "POST";
  const handler = method === "PATCH" ? PATCH : POST;
  const result = await handler(new Request(url, { method, headers }), options(...path.split("/")));
  expect(result.status).toBe(405);
  expect(result.headers.get("allow")).toBe(allow);
});

it("advertises PATCH support through authenticated service discovery", async () => {
  const response = await GET(new Request(url.replace(/Users$/, "ServiceProviderConfig"), { headers }), options("ServiceProviderConfig"));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ patch: { supported: true } });
});
