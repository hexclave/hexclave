import { describe, expect, it, vi } from "vitest";
import { createTeamIdentityMethods, readTeamSsoProvider } from "./identity";

const access = { allowed: false, provider_id: "employee", require_sso: true, sso_verified: false };

describe("team identity", () => {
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
    await expect(team.rotateScimToken()).rejects.toThrow(/^The server did not return a SCIM token\.$/);
  });
});
