import { describe, expect, it, vi } from "vitest";
import { createTeamIdentityMethods, readTeamSsoProvider } from "./identity";

const access = { allowed: false, provider_id: "employee", require_sso: true, sso_verified: false };

describe("team identity", () => {
  it("round-trips opaque versions across policy and SCIM mutations", async () => {
    const identity = {
      provider_id: null, provider_changed: false, provider_review: null, require_sso: false, auto_join: false,
      default_permission_ids: [], scim_enabled: false, scim_base_url: "/scim", available_providers: [], available_permission_ids: [],
    };
    const request = vi.fn(async () => Response.json(identity))
      .mockResolvedValueOnce(Response.json({ ...identity, version: "initial" }))
      .mockResolvedValueOnce(Response.json({ ...identity, version: "next&+" }))
      .mockResolvedValueOnce(Response.json({ token: "secret", version: "third/#" }))
      .mockResolvedValueOnce(Response.json({ version: "last" }));
    const team = createTeamIdentityMethods("team", request, {
      getTeamSsoProvider: async () => null,
      signInWithOAuth: async () => {},
    });
    const initial = await team.getIdentity();
    const updated = await team.updateIdentity({ ...initial, expectedVersion: initial.version });
    expect(request).toHaveBeenCalledWith("/teams/team/identity", expect.objectContaining({ method: "PUT", body: expect.stringContaining('"expected_version":"initial"') }));
    const rotated = await team.rotateScimToken({ expectedVersion: updated.version });
    expect(request).toHaveBeenCalledWith("/teams/team/identity/scim-token?expected_version=next%26%2B", { method: "POST" });
    expect(rotated).toEqual({ token: "secret", version: "third/#" });
    expect(await team.disableScim({ expectedVersion: rotated.version })).toEqual({ version: "last" });
    expect(request).toHaveBeenCalledWith("/teams/team/identity/scim-token?expected_version=third%2F%23", { method: "DELETE" });
    await expect(team.getIdentity()).rejects.toThrow();
  });

  it("requires a current, assigned provider before starting OAuth for a locked team", async () => {
    const request = vi.fn(async () => Response.json(access));
    const app = {
      getTeamSsoProvider: vi.fn(async () => await readTeamSsoProvider(Response.json({ provider: { id: "employee", display_name: "Employee sign-in" } }))),
      signInWithOAuth: vi.fn(async () => {}),
    };
    const team = createTeamIdentityMethods("team/id", request, app);
    expect(await team.getIdentityAccess()).toEqual({ allowed: false, providerId: "employee", requireSso: true, ssoVerified: false });
    expect(request).toHaveBeenCalledWith("/teams/team%2Fid/identity/access", { method: "GET" }, {});
    expect(app.signInWithOAuth).not.toHaveBeenCalled();
    app.getTeamSsoProvider.mockResolvedValueOnce(null);
    await expect(team.signInWithSso()).rejects.toThrow("no active SSO provider");
    expect(app.signInWithOAuth).not.toHaveBeenCalled();
    await team.signInWithSso({ returnTo: "/settings" });
    expect(app.signInWithOAuth).toHaveBeenCalledWith("employee", { returnTo: "/settings" });
  });

  it("does not coerce invalid access flags or include token material in errors", async () => {
    const request = vi.fn(async () => Response.json({ ...access, allowed: "false" }));
    const team = createTeamIdentityMethods("team", request, {
      getTeamSsoProvider: async () => null,
      signInWithOAuth: async () => {},
    });
    await expect(team.getIdentityAccess()).rejects.toThrow();
    request.mockResolvedValueOnce(Response.json({ token: { value: "sensitive" } }));
    const options = { expectedVersion: "initial" };
    await expect(team.rotateScimToken(options)).rejects.toThrow(/^The server did not return a SCIM token\.$/);
    request.mockResolvedValueOnce(Response.json({ token: "sensitive" }));
    await expect(team.rotateScimToken(options)).rejects.toThrow(/^The server did not return an identity version\.$/);
    request.mockResolvedValueOnce(Response.json({ version: 1 }));
    await expect(team.disableScim(options)).rejects.toThrow(/identity version/);
  });
});
