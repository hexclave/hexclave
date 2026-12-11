import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureInternalProjectPlatformAdmin, isPlatformAdmin } from "./platform-admin";
import * as projects from "./projects";

vi.mock("./projects", () => ({
  listManagedProjectIds: vi.fn(),
}));

const mockListManagedProjectIds = vi.mocked(projects.listManagedProjectIds);

beforeEach(() => {
  mockListManagedProjectIds.mockReset();
});

// The actual user object is only forwarded to listManagedProjectIds, which is
// mocked, so the concrete shape doesn't matter. UsersCrud["Admin"]["Read"] is a
// large generated type; building a full fixture adds noise without value here.
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- see above
const fakeUser: Parameters<typeof isPlatformAdmin>[0] = { id: "user-1" } as any;

describe("isPlatformAdmin", () => {
  it("returns true when user manages the internal project", async () => {
    mockListManagedProjectIds.mockResolvedValue(["internal", "other-project"]);
    await expect(isPlatformAdmin(fakeUser)).resolves.toBe(true);
    expect(mockListManagedProjectIds).toHaveBeenCalledWith(fakeUser);
  });

  it("returns false when user does not manage the internal project", async () => {
    mockListManagedProjectIds.mockResolvedValue(["some-project", "another-project"]);
    await expect(isPlatformAdmin(fakeUser)).resolves.toBe(false);
  });

  it("returns false when user manages no projects", async () => {
    mockListManagedProjectIds.mockResolvedValue([]);
    await expect(isPlatformAdmin(fakeUser)).resolves.toBe(false);
  });
});

describe("ensureInternalProjectPlatformAdmin", () => {
  const internalProject = { id: "internal" };

  it("returns the user for platform admins on the internal project", async () => {
    mockListManagedProjectIds.mockResolvedValue(["internal"]);
    await expect(ensureInternalProjectPlatformAdmin({ project: internalProject, user: fakeUser })).resolves.toBe(fakeUser);
  });

  it("requires a signed-in user, since client auth alone is satisfied by the public publishable key", async () => {
    await expect(ensureInternalProjectPlatformAdmin({ project: internalProject, user: undefined })).rejects.toMatchObject({
      errorCode: "USER_AUTHENTICATION_REQUIRED",
    });
    expect(mockListManagedProjectIds).not.toHaveBeenCalled();
  });

  it("rejects calls made with a project other than the internal one, even by platform admins", async () => {
    mockListManagedProjectIds.mockResolvedValue(["internal"]);
    await expect(ensureInternalProjectPlatformAdmin({ project: { id: "customer-project" }, user: fakeUser })).rejects.toMatchObject({
      errorCode: "EXPECTED_INTERNAL_PROJECT",
    });
  });

  it("throws a 403 naming platform admins for internal-project users outside the platform team", async () => {
    mockListManagedProjectIds.mockResolvedValue(["customer-project"]);
    await expect(ensureInternalProjectPlatformAdmin({ project: internalProject, user: fakeUser })).rejects.toMatchObject({
      statusCode: 403,
      message: "This is only available to Hexclave platform admins.",
    });
  });

  it("throws a 403 for users who manage no projects at all", async () => {
    mockListManagedProjectIds.mockResolvedValue([]);
    await expect(ensureInternalProjectPlatformAdmin({ project: internalProject, user: fakeUser })).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
