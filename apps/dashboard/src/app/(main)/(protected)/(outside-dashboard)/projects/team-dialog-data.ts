import type { Team } from "@hexclave/next";
import { isPaidPlan } from "@hexclave/shared/dist/plans";
import { getArePlanLimitsEnforced, listInvitations } from "./actions";

export async function loadTeamDialogData(team: Pick<Team, "id" | "listUsers" | "getItem" | "listProducts">, canManageBilling: boolean) {
  const [users, management] = await Promise.all([
    team.listUsers(),
    canManageBilling ? loadManagementData(team) : null,
  ]);
  return { users, management };
}

async function loadManagementData(team: Pick<Team, "id" | "getItem" | "listProducts">) {
  const [invitations, admins, products, arePlanLimitsEnforced] = await Promise.all([
    listInvitations(team.id),
    team.getItem("dashboard_admins"),
    team.listProducts(),
    getArePlanLimitsEnforced(),
  ]);
  return { invitations, seatLimit: admins.quantity, hasPaidPlan: isPaidPlan(products), arePlanLimitsEnforced };
}
