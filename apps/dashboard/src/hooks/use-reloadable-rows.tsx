import { captureError } from "@hexclave/shared/dist/utils/errors";
import { runAsynchronously } from "@hexclave/shared/dist/utils/promises";
import { Result } from "@hexclave/shared/dist/utils/results";
import { useCallback, useEffect, useRef, useState } from "react";

type RowsState<T> = { status: "loading" | "error" | "ok", rows: T[] };

type LoadedRows<T> = RowsState<T> & { load: () => Promise<T[]> };

/**
 * Loads rows that have no reactive SDK hook, and lets the caller reload them after a mutation. `load` must be
 * referentially stable; passing a new one starts over from the loading state.
 *
 * A failed reload drops the previous rows: these tables show who currently has access, so an error is safer than a
 * list that may be out of date.
 */
export function useReloadableRows<T>(load: () => Promise<T[]>) {
  const [loaded, setLoaded] = useState<LoadedRows<T> | null>(null);
  const latestLoadRef = useRef(load);
  const latestRequestRef = useRef(0);
  // Starting a request makes the results of all earlier ones be ignored
  const startRequest = useCallback(() => ++latestRequestRef.current, []);

  const reload = useCallback(async () => {
    // Not the `load` from the render that `reload` was taken from: a mutation can still be running when the loader
    // changes, and reloading with the old one afterwards would replace the current loader's rows
    const load = latestLoadRef.current;
    const request = startRequest();
    const result = await Result.fromThrowingAsync(load);
    if (request !== latestRequestRef.current) return;
    if (result.status === "error") {
      captureError("use-reloadable-rows", result.error);
      setLoaded({ load, status: "error", rows: [] });
      return;
    }
    setLoaded({ load, status: "ok", rows: result.data });
  }, [startRequest]);

  useEffect(() => {
    latestLoadRef.current = load;
    runAsynchronously(reload());
    return () => {
      startRequest();
    };
  }, [load, reload, startRequest]);

  // Checked while rendering, as resetting the state in an effect would still show the previous loader's rows (for example
  // another user's sessions) for one render
  const state: RowsState<T> = loaded?.load === load ? { status: loaded.status, rows: loaded.rows } : { status: "loading", rows: [] };
  return { ...state, reload };
}
