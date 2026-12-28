// @vitest-environment jsdom

import { stubDataGridLayout } from "@/components/data-table/data-grid-test-layout";
import type { ServerUser } from "@hexclave/next";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UserSessionsSection } from "./user-sessions";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));
vi.mock("@hexclave/shared/dist/utils/errors", async (importOriginal) => ({
  ...await importOriginal<typeof import("@hexclave/shared/dist/utils/errors")>(),
  captureError: vi.fn(),
}));

beforeEach(stubDataGridLayout);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createSession(id: string, cityName: string, isCurrentSession = false) {
  return {
    id,
    userId: "user",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    lastUsedAt: new Date("2026-01-02T00:00:00Z"),
    isImpersonation: false,
    isCurrentSession,
    geoInfo: { ip: "192.0.2.1", cityName, countryCode: "CH", regionCode: null, latitude: null, longitude: null, tzIdentifier: null },
  };
}

function createUser(initialSessions: ReturnType<typeof createSession>[]) {
  let sessions = initialSessions;
  const externalAuthProviders: ServerUser["externalAuthProviders"] = [];
  return {
    externalAuthProviders,
    getActiveSessions: vi.fn(async () => sessions),
    revokeSession: vi.fn(async (id: string) => {
      sessions = sessions.filter((session) => session.id !== id);
    }),
    addSession: (session: ReturnType<typeof createSession>) => {
      sessions = [...sessions, session];
    },
  };
}

it("signs out only the chosen session, after confirmation", async () => {
  const user = createUser([createSession("1", "Zurich"), createSession("2", "Geneva")]);
  render(<UserSessionsSection user={user} />);
  expect(await screen.findByText("Zurich, CH")).toBeTruthy();

  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[1]);
  const dialog = within(await screen.findByRole("dialog"));
  expect(user.revokeSession).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Sign out" }));

  await waitFor(() => expect(screen.queryByText("Geneva, CH")).toBeNull());
  expect(user.revokeSession.mock.calls).toEqual([["2"]]);
  expect(screen.getByText("Zurich, CH")).toBeTruthy();
});

it("signs out everywhere, including sessions started after loading, but not the admin's own session", async () => {
  const user = createUser([createSession("1", "Zurich"), createSession("mine", "Basel", true)]);
  render(<UserSessionsSection user={user} />);
  await screen.findByText("Zurich, CH");
  user.addSession(createSession("late", "Bern"));

  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign out everywhere" }));

  await waitFor(() => expect(screen.queryByText("Zurich, CH")).toBeNull());
  expect(user.revokeSession.mock.calls.flat().sort()).toEqual(["1", "late"]);
  expect(screen.getByText("Basel, CH")).toBeTruthy();
});

it("still signs out the other sessions when one fails, and says how many are left", async () => {
  const user = createUser([createSession("1", "Zurich"), createSession("2", "Geneva"), createSession("3", "Bern")]);
  user.revokeSession.mockRejectedValueOnce(new Error("secret details"));
  render(<UserSessionsSection user={user} />);
  await screen.findByText("Zurich, CH");

  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Sign out everywhere" }));

  expect(await dialog.findByText("Couldn't sign out 1 session")).toBeTruthy();
  expect(screen.queryByText(/secret details/)).toBeNull();
  expect(screen.getByText("Zurich, CH")).toBeTruthy();
  expect(screen.queryByText("Geneva, CH")).toBeNull();
  expect(screen.queryByText("Bern, CH")).toBeNull();

  fireEvent.click(dialog.getByRole("button", { name: "Sign out everywhere" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("Zurich, CH")).toBeNull();
});

it("doesn't close another session's dialog when an earlier, dismissed one finishes", async () => {
  const user = createUser([createSession("1", "Zurich"), createSession("2", "Geneva")]);
  let finishFirst = () => {};
  user.revokeSession.mockImplementationOnce(async () => await new Promise<void>((resolve) => {
    finishFirst = resolve;
  }));
  render(<UserSessionsSection user={user} />);
  await screen.findByText("Zurich, CH");

  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);
  const firstDialog = within(await screen.findByRole("dialog"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(user.revokeSession).toHaveBeenCalledWith("1"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[1]);
  await screen.findByRole("dialog");
  const loadsBefore = user.getActiveSessions.mock.calls.length;
  await act(async () => finishFirst());
  await waitFor(() => expect(user.getActiveSessions.mock.calls.length).toBeGreaterThan(loadsBefore));
  await act(async () => {});
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(user.revokeSession).toHaveBeenLastCalledWith("2"));
});

it("keeps showing a session's error when an earlier, dismissed sign-out fails later", async () => {
  const user = createUser([createSession("1", "Zurich"), createSession("2", "Geneva")]);
  let failFirst = () => {};
  user.revokeSession.mockImplementationOnce(async () => await new Promise<void>((_, reject) => {
    failFirst = () => reject(new Error("first"));
  }));
  user.revokeSession.mockRejectedValueOnce(new Error("second"));
  render(<UserSessionsSection user={user} />);
  await screen.findByText("Zurich, CH");

  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);
  const firstDialog = within(await screen.findByRole("dialog"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(user.revokeSession).toHaveBeenCalledWith("1"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[1]);
  const secondDialog = within(await screen.findByRole("dialog"));
  fireEvent.click(secondDialog.getByRole("button", { name: "Sign out" }));
  await secondDialog.findByText("Couldn't sign out 1 session");
  const loadsBefore = user.getActiveSessions.mock.calls.length;
  await act(async () => failFirst());
  await waitFor(() => expect(user.getActiveSessions.mock.calls.length).toBeGreaterThan(loadsBefore));
  await act(async () => {});
  // Queried again, as the earlier dialog's element would keep its text even after being closed
  expect(within(screen.getByRole("dialog")).getByText("Couldn't sign out 1 session")).toBeTruthy();
});

it("doesn't close a reopened sign-out-everywhere dialog when the first run finishes", async () => {
  const user = createUser([createSession("1", "Zurich")]);
  let finishFirst = () => {};
  user.revokeSession.mockImplementationOnce(async () => await new Promise<void>((resolve) => {
    finishFirst = resolve;
  }));
  render(<UserSessionsSection user={user} />);
  await screen.findByText("Zurich, CH");

  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  const firstDialog = within(await screen.findByRole("dialog"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Sign out everywhere" }));
  await waitFor(() => expect(user.revokeSession).toHaveBeenCalledWith("1"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  await screen.findByRole("dialog");
  user.addSession(createSession("late", "Bern"));
  const loadsBefore = user.getActiveSessions.mock.calls.length;
  await act(async () => finishFirst());
  await waitFor(() => expect(user.getActiveSessions.mock.calls.length).toBeGreaterThan(loadsBefore));
  await act(async () => {});
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Sign out everywhere" }));
  await waitFor(() => expect(user.revokeSession).toHaveBeenCalledWith("late"));
});

it.each(["succeeds", "fails"])("keeps a reopened sign-out-everywhere dialog's own error when the first run %s later", async (outcome) => {
  const user = createUser([createSession("1", "Zurich"), createSession("2", "Geneva")]);
  const settleFirstRun: (() => void)[] = [];
  for (let i = 0; i < 2; i++) {
    user.revokeSession.mockImplementationOnce(async () => await new Promise<void>((resolve, reject) => {
      settleFirstRun.push(outcome === "succeeds" ? resolve : () => reject(new Error("first run")));
    }));
  }
  render(<UserSessionsSection user={user} />);
  await screen.findByText("Zurich, CH");

  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  const firstDialog = within(await screen.findByRole("dialog"));
  fireEvent.click(firstDialog.getByRole("button", { name: "Sign out everywhere" }));
  await waitFor(() => expect(settleFirstRun.length).toBe(2));
  fireEvent.click(firstDialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // Only one of the two sessions fails in the second run, so that its error differs from the first run's
  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  const secondDialog = within(await screen.findByRole("dialog"));
  user.revokeSession.mockRejectedValueOnce(new Error("second run"));
  fireEvent.click(secondDialog.getByRole("button", { name: "Sign out everywhere" }));
  await secondDialog.findByText("Couldn't sign out 1 session");

  const loadsBefore = user.getActiveSessions.mock.calls.length;
  await act(async () => settleFirstRun.forEach((settle) => settle()));
  await waitFor(() => expect(user.getActiveSessions.mock.calls.length).toBeGreaterThan(loadsBefore));
  await act(async () => {});
  // Queried again, as the earlier dialog's element would keep its text even after being closed
  expect(within(screen.getByRole("dialog")).getByText("Couldn't sign out 1 session")).toBeTruthy();
});

it("shows a load failure instead of an empty list, and can retry", async () => {
  const user = createUser([createSession("1", "Zurich")]);
  user.getActiveSessions.mockRejectedValueOnce(new Error("secret details"));
  render(<UserSessionsSection user={user} />);

  expect(await screen.findByText("Couldn't load sessions.")).toBeTruthy();
  expect(screen.queryByText("No active sessions")).toBeNull();
  expect(screen.queryByText(/secret details/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Zurich, CH")).toBeTruthy();
});
