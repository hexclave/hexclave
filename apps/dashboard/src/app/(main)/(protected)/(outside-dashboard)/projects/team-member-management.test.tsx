// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionDialogProps } from "@/components/ui/action-dialog";
import type { DesignListItemRowProps } from "@/components/design-components/list";
import { KnownErrors } from "@hexclave/shared/dist/known-errors";
import { runAsynchronously } from "@hexclave/shared/dist/utils/promises";

vi.mock("@/components/design-components", () => ({
  DesignAlert: (props: { title: string, description: string }) => <div role="alert">{props.title}: {props.description}</div>,
  DesignListItemRow: (props: DesignListItemRowProps) => <div>
    {props.title} {props.subtitle}
    {props.buttons?.map(button => typeof button.onClick === "function" && <button key={button.id} aria-label={button.ariaLabel} onClick={() => runAsynchronously(async () => {
      if (typeof button.onClick === "function") await button.onClick();
    })}>{button.label}</button>)}
  </div>,
}));

vi.mock("@/components/ui/action-dialog", () => ({
  ActionDialog: (props: ActionDialogProps) => {
    const close = () => {
      props.onOpenChange?.(false);
      props.onCloseAutoFocus?.(new Event("closeAutoFocus"));
    };
    return <div role="dialog">
      {props.description}
      <button onClick={() => runAsynchronously(async () => {
        if (typeof props.okButton === "object") await props.okButton.onClick?.();
        close();
      })}>Remove member</button>
      <button onClick={close}>Cancel</button>
    </div>;
  },
}));

vi.mock("@hexclave/shared/dist/utils/errors", async importOriginal => ({
  ...await importOriginal<typeof import("@hexclave/shared/dist/utils/errors")>(),
  captureError: vi.fn(),
}));

import { TeamMemberManagement } from "./team-member-management";

afterEach(cleanup);

const members = [
  { id: "current", teamProfile: { displayName: "Current admin", profileImageUrl: null } },
  { id: "other", teamProfile: { displayName: "Other admin", profileImageUrl: null } },
  { id: "third", teamProfile: { displayName: "Third member", profileImageUrl: null } },
];

function setup(canRemoveMembers = true) {
  const removeUser = vi.fn(async (_userId: string) => {});
  const onRemoved = vi.fn(async () => {});
  render(<TeamMemberManagement
    team={{ displayName: "Example team", removeUser }}
    members={members}
    currentUserId="current"
    canRemoveMembers={canRemoveMembers}
    onRemoved={onRemoved}
  />);
  return { removeUser, onRemoved };
}

describe("dashboard team member management", () => {
  it("lists members but hides removal without permission", () => {
    setup(false);
    expect(screen.getByText(/Current admin/)).toBeTruthy();
    expect(screen.getByText(/Other admin/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Other admin from team" })).toBeNull();
  });

  it("does not offer self-removal and requires confirmation before removing someone else", async () => {
    const { removeUser, onRemoved } = setup();
    expect(screen.getAllByRole("button", { name: /^Remove .* from team$/ }).map(button => button.getAttribute("aria-label"))).toMatchInlineSnapshot(`
      [
        "Remove Other admin from team",
        "Remove Third member from team",
      ]
    `);
    fireEvent.click(screen.getByRole("button", { name: "Remove Other admin from team" }));
    expect(screen.getByRole("dialog").textContent).toContain("all projects it owns");
    expect(removeUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removeUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove Other admin from team" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
    expect(removeUser).toHaveBeenCalledTimes(1);
    expect(removeUser).toHaveBeenCalledWith("other");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("returns focus to the remove button on cancel, and to the member list after a removal", async () => {
    setup();
    const removeButton = screen.getByRole("button", { name: "Remove Other admin from team" });
    removeButton.focus();
    fireEvent.click(removeButton);
    screen.getByRole("button", { name: "Cancel" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(removeButton);

    fireEvent.click(removeButton);
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement?.contains(removeButton)).toBe(true);
    expect(document.activeElement).not.toBe(removeButton);
  });

  it("keeps a newer confirmation open when a dismissed removal finishes", async () => {
    const { removeUser, onRemoved } = setup();
    let finishRemoval = () => {};
    removeUser.mockImplementationOnce(() => new Promise<void>(resolve => {
      finishRemoval = resolve;
    }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Other admin from team" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Third member from team" }));

    await act(async () => finishRemoval());
    // The dismissed removal still went through, so the member list has to refresh.
    expect(onRemoved).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog").textContent).toContain("Third member");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the member whose removal failed after another confirmation was opened", async () => {
    const { removeUser } = setup();
    let failRemoval = () => {};
    removeUser.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      failRemoval = () => reject(new Error("Upstream internal details"));
    }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Other admin from team" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Third member from team" }));

    await act(async () => failRemoval());
    expect(screen.getByRole("dialog").textContent).toContain("Third member");
    expect(screen.getByRole("alert").textContent).toMatchInlineSnapshot(`"Could not remove member: Other admin: Something went wrong. Please try again."`);
  });

  it("tells admins why a directory-managed member can't be removed", async () => {
    const { removeUser } = setup();
    removeUser.mockRejectedValueOnce(new KnownErrors.TeamMemberManagedByScim());
    fireEvent.click(screen.getByRole("button", { name: "Remove Other admin from team" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Deactivate this member in the SCIM directory");
  });

  it("shows a persistent error without exposing unexpected server errors", async () => {
    const { removeUser, onRemoved } = setup();
    removeUser.mockRejectedValueOnce(new Error("Upstream internal details"));
    fireEvent.click(screen.getByRole("button", { name: "Remove Other admin from team" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Please try again");
    expect(screen.queryByText(/Upstream internal details/)).toBeNull();
    expect(onRemoved).not.toHaveBeenCalled();
  });
});
