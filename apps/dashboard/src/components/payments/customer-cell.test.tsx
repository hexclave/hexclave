// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { app, captureError } = vi.hoisted(() => ({
  app: {
    projectId: "project",
    useUser: vi.fn(),
    useTeam: vi.fn(),
    getUser: vi.fn(),
    getTeam: vi.fn(),
  },
  captureError: vi.fn(),
}));

vi.mock("@/app/(main)/(protected)/projects/[projectId]/use-admin-app", () => ({ useAdminApp: () => app }));
vi.mock("../link", () => ({ Link: (props: { href: string, children: React.ReactNode }) => <a href={props.href}>{props.children}</a> }));
vi.mock("@hexclave/shared/dist/utils/errors", async importOriginal => ({
  ...await importOriginal<typeof import("@hexclave/shared/dist/utils/errors")>(),
  captureError,
}));

import { CustomerCell } from "./customer-cell";

const user = { displayName: "Example user", primaryEmail: null, profileImageUrl: null };
const team = { displayName: "Example team", profileImageUrl: null };

describe("CustomerCell", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // React logs errors even if a boundary handles them.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("only replaces the cell whose lookup failed", () => {
    const error = new Error("Upstream internal details");
    app.useUser.mockImplementation(() => {
      throw error;
    });
    app.useTeam.mockReturnValue(team);
    render(<>
      <CustomerCell customerType="user" customerId="user-id" />
      <CustomerCell customerType="team" customerId="team-id" />
    </>);

    expect(screen.getByLabelText("Couldn't load this user")).toBeTruthy();
    expect(screen.getByText("user-id")).toBeTruthy();
    expect(screen.queryByText(/Upstream internal details/)).toBeNull();
    expect(screen.getByRole("link").textContent).toContain("Example team");
    expect(captureError).toHaveBeenCalledWith("payments-customer-cell-lookup", error);
  });

  it.each([
    { customerType: "user", useLookup: app.useUser, getLookup: app.getUser, customer: user },
    { customerType: "team", useLookup: app.useTeam, getLookup: app.getTeam, customer: team },
  ] as const)("refetches a failed $customerType on retry", async ({ customerType, useLookup, getLookup, customer }) => {
    // Like the SDK, keep throwing the cached error until the customer has been refetched.
    let isRefetched = false;
    useLookup.mockImplementation(() => {
      if (!isRefetched) throw new Error("Lookup failed");
      return customer;
    });
    getLookup.mockImplementation(async () => {
      isRefetched = true;
      return customer;
    });
    render(<CustomerCell customerType={customerType} customerId="customer-id" />);

    fireEvent.click(screen.getByRole("button", { name: `Retry loading ${customerType} customer-id` }));
    await waitFor(() => expect(screen.getByRole("link").textContent).toContain(customer.displayName));
    expect(getLookup).toHaveBeenCalledWith("customer-id");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the ID without an error for customers that no longer exist", () => {
    app.useUser.mockReturnValue(null);
    render(<CustomerCell customerType="user" customerId="deleted-id" />);
    expect(screen.getByText("deleted-id")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(captureError).not.toHaveBeenCalled();
  });
});
