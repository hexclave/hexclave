// @vitest-environment jsdom

import { KnownErrors } from "@hexclave/shared";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MFA } from "./mfa";

const app = vi.hoisted(() => ({ signInWithMfa: vi.fn(), redirectToSignIn: vi.fn() }));
vi.mock("..", () => ({ useStackApp: () => app }));
vi.mock("../lib/translations", () => ({ useTranslation: () => ({ t: (text: string) => text }) }));
vi.mock("../components/elements/form-warning", () => ({ FormWarningText: () => null }));
vi.mock("../components/elements/maybe-full-page", () => ({ MaybeFullPage: ({ children }: React.PropsWithChildren) => children }));
vi.mock("@hexclave/ui", () => ({
  Button: "button", Typography: "div", Spinner: "span", cn: () => "",
  InputOTPGroup: "div", InputOTPSlot: "span",
  InputOTP: ({ onChange, disabled }: { disabled: boolean, onChange: (value: string) => void }) => (
    <button type="button" disabled={disabled} onClick={() => onChange("123456")}>Enter code</button>
  ),
}));

it.each([
  { action: "retry", error: new KnownErrors.AuthRateLimitExceeded(), terminal: false },
  { action: "restart", error: new KnownErrors.AuthRateLimitExceeded(), terminal: false },
  { action: "restart", error: new KnownErrors.VerificationCodeNotFound(), terminal: true },
  { action: "restart", error: new KnownErrors.VerificationCodeAlreadyUsed(), terminal: true },
  { action: "restart", error: new KnownErrors.VerificationCodeExpired(), terminal: true },
  { action: "restart", error: new KnownErrors.VerificationCodeMaxAttemptsReached(), terminal: true },
])("allows MFA $action after $error.errorCode", async ({ action, error, terminal }) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSuccess = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.setItem("hexclave_mfa_attempt_code", "challenge");
  sessionStorage.setItem("stack_mfa_attempt_code", "legacy");
  try {
    if (terminal) {
      app.signInWithMfa.mockResolvedValueOnce({ status: "error", error });
    } else {
      app.signInWithMfa.mockRejectedValueOnce(error);
    }
    await act(async () => root.render(<MFA onSuccess={onSuccess} />));
    await act(async () => container.querySelector<HTMLButtonElement>("form button")?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(terminal ? "Verification failed" : "up to 10 minutes");
    expect(container.querySelector<HTMLButtonElement>("form button")?.disabled).toBe(terminal);
    expect(sessionStorage.getItem("hexclave_mfa_attempt_code")).toBe("challenge");
    expect(sessionStorage.getItem("stack_mfa_attempt_code")).toBe("legacy");
    if (action === "retry") {
      app.signInWithMfa.mockResolvedValueOnce({ status: "ok" });
      await act(async () => container.querySelector<HTMLButtonElement>("form button")?.click());
      expect(app.signInWithMfa).toHaveBeenNthCalledWith(2, "123456", "challenge", { noRedirect: true });
      expect(onSuccess).toHaveBeenCalledOnce();
    } else {
      await act(async () => container.querySelector<HTMLButtonElement>('[role="alert"] + button')?.click());
      expect(app.redirectToSignIn).toHaveBeenCalledOnce();
    }
    expect(sessionStorage.getItem("hexclave_mfa_attempt_code")).toBeNull();
    expect(sessionStorage.getItem("stack_mfa_attempt_code")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});
