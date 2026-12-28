// @vitest-environment jsdom

import { stubDataGridLayout } from "@/components/data-table/data-grid-test-layout";
import type { ServerTeam, ServerUser } from "@hexclave/next";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TeamApiKeysSection, UserApiKeysSection } from "./api-keys-section";

type UserApiKey = Awaited<ReturnType<ServerUser["listApiKeys"]>>[number];
type TeamApiKey = Awaited<ReturnType<ServerTeam["listApiKeys"]>>[number];

const enabled = vi.hoisted(() => ({ user: true, team: true }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));
vi.mock("@/app/(main)/(protected)/projects/[projectId]/use-admin-app", () => ({
  useAdminApp: () => ({ projectId: "project", useProject: () => ({ useConfig: () => ({ apiKeys: { enabled } }) }) }),
}));
vi.mock("@/components/link", () => ({ StyledLink: "a" }));

beforeEach(() => {
  stubDataGridLayout();
  enabled.user = true;
  enabled.team = true;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createKeyFields(id: string, whyInvalid: "manually-revoked" | "expired" | null = null) {
  let invalidReason = whyInvalid;
  return {
    id,
    description: `Key ${id}`,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    value: { lastFour: `${id}xyz` },
    update: vi.fn(async () => {}),
    revoke: vi.fn(async () => {
      invalidReason = "manually-revoked";
    }),
    isValid: () => invalidReason === null,
    whyInvalid: () => invalidReason,
  };
}

function createTeamPage(teams: Pick<ServerTeam, "id" | "displayName">[], nextCursor: string | null) {
  return Object.assign(teams, { nextCursor });
}

it("lists keys tied to any of the user's teams, and revokes them", async () => {
  const unrestricted: UserApiKey = { ...createKeyFields("a"), type: "user", userId: "user" };
  const memberKey: UserApiKey = { ...createKeyFields("b"), type: "user", userId: "user", memberTeamId: "team-2" };
  const user = {
    listApiKeys: vi.fn(async (options?: { memberTeamId: string }) => {
      if (options == null) return [unrestricted];
      return options.memberTeamId === "team-2" ? [memberKey] : [];
    }),
    listTeams: vi.fn(async (options?: { cursor?: string }) => options?.cursor == null
      ? createTeamPage([{ id: "team-1", displayName: "First team" }], "next")
      : createTeamPage([{ id: "team-2", displayName: "Second team" }], null)),
  };
  render(<UserApiKeysSection user={user} />);

  expect(await screen.findByText("Key a")).toBeTruthy();
  expect(screen.getByText(/Only for Second team/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Revoke Key b" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(memberKey.revoke).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Revoke key" }));

  expect(await screen.findByText("Revoked")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke Key b" })).toBeNull());
  expect(memberKey.revoke).toHaveBeenCalledTimes(1);
  expect(unrestricted.revoke).not.toHaveBeenCalled();
});

it("shows the status of a team's keys and only offers to revoke working ones", async () => {
  const keys: TeamApiKey[] = [
    { ...createKeyFields("a"), type: "team", teamId: "team" },
    { ...createKeyFields("b", "expired"), type: "team", teamId: "team" },
    { ...createKeyFields("c", "manually-revoked"), type: "team", teamId: "team" },
  ];
  render(<TeamApiKeysSection team={{ listApiKeys: async () => keys }} />);

  expect(await screen.findByText("Expired")).toBeTruthy();
  expect(screen.getByText("Revoked")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Revoke / }).map((button) => button.getAttribute("aria-label"))).toEqual(["Revoke Key a"]);
});

it("explains that keys are turned off instead of making requests the backend rejects", () => {
  enabled.team = false;
  const listApiKeys = vi.fn(async () => []);
  render(<TeamApiKeysSection team={{ listApiKeys }} />);
  expect(screen.getByText("Team API keys are turned off")).toBeTruthy();
  expect(listApiKeys).not.toHaveBeenCalled();
});
