// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DesignListItemRow } from "./list";

afterEach(cleanup);

describe("DesignListItemRow buttons", () => {
  it.each(["text", "icon"] as const)("uses ariaLabel as the accessible name of direct and menu %s buttons", display => {
    render(<DesignListItemRow
      title="Example member"
      buttons={[
        { id: "direct", label: "Remove", ariaLabel: "Remove Example member", display, onClick: () => {} },
        { id: "menu", label: "More", ariaLabel: "More actions for Example member", display, onClick: [{ id: "edit", label: "Edit" }] },
      ]}
    />);
    expect(screen.getByRole("button", { name: "Remove Example member" })).toBeTruthy();
    const menuTrigger = screen.getByRole("button", { name: "More actions for Example member" });
    expect(menuTrigger.textContent).toBe(display === "text" ? "More" : "");
  });

  it("falls back to the label when there is no ariaLabel", () => {
    render(<DesignListItemRow
      title="Example member"
      buttons={[
        { id: "text", label: "More", onClick: [{ id: "edit", label: "Edit" }] },
        { id: "icon", label: "Options", display: "icon", onClick: [{ id: "edit", label: "Edit" }] },
      ]}
    />);
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Options" })).toBeTruthy();
  });
});
