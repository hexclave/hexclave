import { vi } from "vitest";

/**
 * Lets DataGrid render its rows in jsdom. The grid only renders the rows that fit its measured height, and jsdom has
 * no layout, so everything measures as 0px and no rows appear. The width is what flex columns grow into. Call `vi.restoreAllMocks()` and
 * `vi.unstubAllGlobals()` to undo.
 */
export function stubDataGridLayout() {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  // jsdom has no canvas and logs an error on each use; the grid falls back to an estimate when it gets null
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
}
