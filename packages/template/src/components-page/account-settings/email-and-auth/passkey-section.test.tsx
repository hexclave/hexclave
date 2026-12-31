// @vitest-environment jsdom

import { KnownErrors } from "@hexclave/shared";
import { runAsynchronously } from "@hexclave/shared/dist/utils/promises";
import { Result } from "@hexclave/shared/dist/utils/results";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PasskeySection } from "./passkey-section";

const mocks = vi.hoisted(() => ({ useUser: vi.fn() }));
vi.mock("../../..", () => ({ useStackApp: () => ({ useProject: () => ({ config: { passkeyEnabled: true } }) }) }));
vi.mock("../../../lib/hooks", () => ({ useUser: mocks.useUser }));
vi.mock("../../../lib/translations", () => ({ useTranslation: () => ({ t: (text: string) => text }) }));
vi.mock("../section", () => ({ Section: ({ children }: React.PropsWithChildren) => children }));
vi.mock("../editable-text", () => ({
  EditableText: ({ value, onSave }: { value: string, onSave: (value: string) => Promise<void> }) => (
    <input defaultValue={value} onBlur={(e) => runAsynchronously(onSave(e.target.value))} />
  ),
}));
vi.mock("@hexclave/ui", () => ({ Button: "button", Typography: "div" }));

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

const createPasskey = (id: string, displayName: string | null = null) => ({
  id, displayName, isSynced: true, createdAt: new Date(0), update: vi.fn(), delete: vi.fn(),
});
const getButtons = () => [...container.querySelectorAll("button")];
const click = async (index: number) => await act(async () => getButtons()[index].click());

async function render(options: { passkeys: ReturnType<typeof createPasskey>[], hasPassword: boolean }) {
  const registerPasskey = vi.fn();
  mocks.useUser.mockReturnValue({
    hasPassword: options.hasPassword,
    oauthProviders: [],
    otpAuthEnabled: false,
    useContactChannels: () => [{ type: "email", isVerified: true, usedForAuth: true }],
    usePasskeys: () => options.passkeys,
    registerPasskey,
  });
  await act(async () => root.render(<PasskeySection />));
  return { registerPasskey };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("deletes only the confirmed passkey", async () => {
  const passkeys = [createPasskey("first"), createPasskey("second")];
  await render({ passkeys, hasPassword: false });
  expect(getButtons().map((b) => b.textContent)).toEqual(["Delete", "Delete", "Add new passkey"]);

  await click(1);
  expect(getButtons().map((b) => b.textContent)).toEqual(["Delete", "Delete", "Cancel", "Add new passkey"]);
  expect(passkeys[1].delete).not.toHaveBeenCalled();
  await click(1);
  expect(passkeys[0].delete).not.toHaveBeenCalled();
  expect(passkeys[1].delete).toHaveBeenCalledOnce();
});

it("does not allow overlapping deletions", async () => {
  const passkeys = [createPasskey("first"), createPasskey("second")];
  let finishDeletion = () => {};
  passkeys[0].delete.mockReturnValue(new Promise<void>((resolve) => {
    finishDeletion = resolve;
  }));
  await render({ passkeys, hasPassword: false });
  await click(0);
  await click(0);
  expect(passkeys[0].delete).toHaveBeenCalledOnce();

  const getDeleteButtons = () => getButtons().filter((b) => b.textContent === "Delete");
  expect(getDeleteButtons().map((b) => b.disabled)).toEqual([true, true]);
  await act(async () => finishDeletion());
  expect(getDeleteButtons().map((b) => b.disabled)).toEqual([false, false]);
});

it("renames passkeys and resets them to the default label", async () => {
  const passkeys = [createPasskey("unnamed"), createPasskey("named", "Work laptop")];
  await render({ passkeys, hasPassword: true });
  const inputs = [...container.querySelectorAll("input")];
  expect(inputs.map((input) => input.value)).toEqual(["Synced passkey", "Work laptop"]);

  const rename = async (index: number, name: string) => await act(async () => {
    inputs[index].value = name;
    inputs[index].dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await rename(0, "  Phone ");
  await rename(0, "Synced passkey");
  await rename(1, "  ");
  expect(passkeys[0].update.mock.calls).toEqual([[{ displayName: "Phone" }], [{ displayName: null }]]);
  expect(passkeys[1].update.mock.calls).toEqual([[{ displayName: null }]]);
});

it("does not allow deleting the last sign-in method", async () => {
  await render({ passkeys: [createPasskey("only")], hasPassword: false });
  expect(getButtons().map((b) => b.textContent)).toEqual(["Add new passkey"]);
  expect(container.textContent).toContain("You cannot delete this passkey");

  await render({ passkeys: [createPasskey("only")], hasPassword: true });
  expect(getButtons().map((b) => b.textContent)).toEqual(["Delete", "Add new passkey"]);
});

it("does not allow confirming a deletion after the passkey became the last sign-in method", async () => {
  await render({ passkeys: [createPasskey("only")], hasPassword: true });
  await click(0);
  expect(getButtons().map((b) => b.textContent)).toEqual(["Delete", "Cancel", "Add new passkey"]);

  await render({ passkeys: [createPasskey("only")], hasPassword: false });
  expect(getButtons().map((b) => b.textContent)).toEqual(["Add new passkey"]);
});

it("shows registration errors until registration succeeds", async () => {
  const { registerPasskey } = await render({ passkeys: [], hasPassword: true });
  registerPasskey.mockResolvedValueOnce(Result.error(new KnownErrors.PasskeyWebAuthnError("Already registered", "InvalidStateError")));
  await click(0);
  expect(container.textContent).toContain("Already registered");

  registerPasskey.mockResolvedValueOnce(Result.ok(undefined));
  await click(0);
  expect(container.textContent).not.toContain("Already registered");
});
