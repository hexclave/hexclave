// @vitest-environment jsdom

import { AsyncCache } from "@hexclave/shared/dist/utils/caches";
import { Result } from "@hexclave/shared/dist/utils/results";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAsyncCache } from "./common";

// The shared package may resolve to another copy of React than this package, which React's hooks don't support
vi.mock("@hexclave/shared/dist/utils/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("@hexclave/shared/dist/utils/react")>(),
  use: React.use,
}));

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("keeps showing the old value while an invalidated cache refetches", async () => {
  let value = "old";
  let finishFetch = () => {};
  const cache = new AsyncCache<[string], Result<string>>(async () => {
    const fetched = value;
    if (fetched === "new") {
      await new Promise<void>((resolve) => {
        finishFetch = resolve;
      });
    }
    return Result.ok(fetched);
  }, { rateLimiter: { concurrency: 1, throttleMs: 0 } });
  const Value = () => useAsyncCache(cache, ["key"] as const, "test");
  const render = async () => await act(async () => root.render(<React.Suspense fallback="loading"><Value /></React.Suspense>));

  await render();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.textContent).toBe("old");
  });

  value = "new";
  let invalidation = Promise.resolve();
  await act(async () => {
    invalidation = cache.invalidate(["key"]);
  });
  await render();
  expect(container.textContent).toBe("old");

  await act(async () => {
    finishFetch();
    await invalidation;
  });
  expect(container.textContent).toBe("new");
});
