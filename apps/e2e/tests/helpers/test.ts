// eslint-disable-next-line no-restricted-imports
import { test as vitestTest } from "vitest";

export const test: typeof vitestTest = vitestTest.extend({});
export const it: typeof vitestTest = test;

// Shared by node and jsdom tests without loading server environment variables.
export const afterTestFinishesCallbacks: (() => Promise<void>)[] = [];
