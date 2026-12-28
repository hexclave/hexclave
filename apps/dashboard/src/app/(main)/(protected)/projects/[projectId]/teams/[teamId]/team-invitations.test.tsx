// @vitest-environment jsdom

import { stubDataGridLayout } from "@/components/data-table/data-grid-test-layout";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TeamInvitationsSection } from "./team-invitations";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

beforeEach(stubDataGridLayout);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("lists pending invitations and cancels only the chosen one, after confirmation", async () => {
  const expiresAt = new Date("2030-01-01T00:00:00Z");
  const first = { id: "1", recipientEmail: "first@example.com", expiresAt, revoke: vi.fn(async () => {}) };
  // Like the SDK, revoking updates what the hook returns
  let removeSecond = () => {};
  const second = { id: "2", recipientEmail: "second@example.com", expiresAt, revoke: vi.fn(async () => removeSecond()) };
  const useInvitations = () => {
    const [invitations, setInvitations] = useState([first, second]);
    removeSecond = () => setInvitations([first]);
    return invitations;
  };
  render(<TeamInvitationsSection team={{ displayName: "Example", useInvitations }} />);

  expect(screen.getByText("first@example.com")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel invitation for second@example.com" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/sent to second@example.com will stop working/)).toBeTruthy();
  expect(second.revoke).not.toHaveBeenCalled();

  fireEvent.click(dialog.getByRole("button", { name: "Cancel invitation" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(second.revoke).toHaveBeenCalledTimes(1);
  expect(first.revoke).not.toHaveBeenCalled();
  expect(screen.queryByText("second@example.com")).toBeNull();
  expect(screen.getByText("first@example.com")).toBeTruthy();
});

it("shows an empty state", () => {
  render(<TeamInvitationsSection team={{ displayName: "Example", useInvitations: () => [] }} />);
  expect(screen.getByText("No pending invitations")).toBeTruthy();
});
