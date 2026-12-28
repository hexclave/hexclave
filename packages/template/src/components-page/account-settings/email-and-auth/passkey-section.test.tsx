// @vitest-environment jsdom

import { KnownErrors } from "@hexclave/shared";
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
vi.mock("@hexclave/ui", () => ({ Button: "button", Typography: "div" }));

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

const createPasskey = (id: string) => ({ id, isSynced: true, createdAt: new Date(0), delete: vi.fn() });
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

it("does not allow deleting the last sign-in method", async () => {
  await render({ passkeys: [createPasskey("only")], hasPassword: false });
  expect(getButtons().map((b) => b.textContent)).toEqual(["Add new passkey"]);
  expect(container.textContent).toContain("You cannot delete this passkey");

  await render({ passkeys: [createPasskey("only")], hasPassword: true });
  expect(getButtons().map((b) => b.textContent)).toEqual(["Delete", "Add new passkey"]);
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
