import { beforeEach, describe, expect, it, vi } from "vitest";
import { getArePlanLimitsEnforced, listInvitations } from "./actions";
import { loadTeamDialogData } from "./team-dialog-data";

vi.mock("./actions", () => ({
  listInvitations: vi.fn(async () => []),
  getArePlanLimitsEnforced: vi.fn(async () => true),
}));

function createTeam() {
  return {
    id: "team",
    listUsers: vi.fn(async () => []),
    getItem: vi.fn(async () => ({ displayName: "Dashboard admins", quantity: 3, nonNegativeQuantity: 3 })),
    listProducts: vi.fn(async () => Object.assign([], { nextCursor: null })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("team dialog data", () => {
  it("loads invited members without requesting admin-only data", async () => {
    const team = createTeam();
    team.getItem.mockRejectedValue(new Error("Team admin permission required"));
    team.listProducts.mockRejectedValue(new Error("Team admin permission required"));

    expect(await loadTeamDialogData(team, false)).toEqual({ users: [], management: null });
    expect(team.listUsers).toHaveBeenCalledOnce();
    expect(team.getItem).not.toHaveBeenCalled();
    expect(team.listProducts).not.toHaveBeenCalled();
    expect(listInvitations).not.toHaveBeenCalled();
    expect(getArePlanLimitsEnforced).not.toHaveBeenCalled();
  });

  it("loads admin seats and invitations for team admins", async () => {
    const team = createTeam();
    expect(await loadTeamDialogData(team, true)).toEqual({
      users: [],
      management: { invitations: [], seatLimit: 3, hasPaidPlan: false, arePlanLimitsEnforced: true },
    });
    expect(team.getItem).toHaveBeenCalledWith("dashboard_admins");
    expect(team.listProducts).toHaveBeenCalledOnce();
    expect(listInvitations).toHaveBeenCalledWith("team");
    expect(getArePlanLimitsEnforced).toHaveBeenCalledOnce();
  });

  it("does not silently replace failed member requests with an empty list", async () => {
    const team = createTeam();
    const error = new Error("Member request failed");
    team.listUsers.mockRejectedValue(error);
    await expect(loadTeamDialogData(team, false)).rejects.toBe(error);
  });

  it("does not silently replace failed admin seat requests with a fallback", async () => {
    const team = createTeam();
    const error = new Error("Seat request failed");
    team.getItem.mockRejectedValue(error);
    await expect(loadTeamDialogData(team, true)).rejects.toBe(error);
  });
});
