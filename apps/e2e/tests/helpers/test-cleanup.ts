// Shared by node and jsdom tests without loading server environment variables.
export const afterTestFinishesCallbacks: (() => Promise<void>)[] = [];
