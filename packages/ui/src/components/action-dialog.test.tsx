// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it } from "vitest";
import { ActionDialog } from "./action-dialog";

afterEach(cleanup);

it("requires confirmation even when the caller explicitly enables OK", () => {
  const dialog = (saving: boolean) => <ActionDialog open title="Enable SCIM" confirmText="I understand" okButton={{ props: { disabled: saving } }} />;
  const { rerender } = render(dialog(false));
  const confirm = screen.getByRole("button", { name: "OK" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(confirm.hasAttribute("disabled")).toBe(false);
  rerender(dialog(true));
  expect(confirm.hasAttribute("disabled")).toBe(true);
});
