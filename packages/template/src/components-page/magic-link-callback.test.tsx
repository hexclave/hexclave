// @vitest-environment jsdom

import { KnownErrors } from "@hexclave/shared";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MagicLinkCallback } from "./magic-link-callback";

const signInWithMagicLink = vi.hoisted(() => vi.fn());
vi.mock("..", () => ({ useStackApp: () => ({ signInWithMagicLink }), useUser: () => null }));
vi.mock("../lib/translations", () => ({ useTranslation: () => ({ t: (text: string) => text }) }));
vi.mock("../components/message-cards/predefined-message-card", () => ({ PredefinedMessageCard: () => null }));
vi.mock("../components/message-cards/message-card", () => ({
  MessageCard: ({ title, children, primaryAction }: React.PropsWithChildren<{ title: string, primaryAction: () => void }>) => (
    <div>{title}{children}<button onClick={primaryAction}>Sign in</button></div>
  ),
}));

it("shows a throttled magic link warning and allows retrying the same link", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    signInWithMagicLink.mockRejectedValueOnce(new KnownErrors.AuthRateLimitExceeded()).mockResolvedValueOnce({ status: "ok" });
    await act(async () => root.render(<MagicLinkCallback searchParams={{ code: "test-link" }} />));
    await act(async () => container.querySelector("button")?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Too many attempts. Please try again in 10 minutes.");
    await act(async () => container.querySelector("button")?.click());
    expect(signInWithMagicLink.mock.calls).toEqual([["test-link"], ["test-link"]]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Signed in successfully!");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
