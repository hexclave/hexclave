import { captureError } from "@hexclave/shared/dist/utils/errors";
import { runAsynchronously } from "@hexclave/shared/dist/utils/promises";
import { Result } from "@hexclave/shared/dist/utils/results";
import { useCallback, useEffect, useRef, useState } from "react";

type RowsState<T> = { status: "loading" | "error" | "ok", rows: T[] };

/**
 * Loads rows that have no reactive SDK hook, and lets the caller reload them after a mutation. `load` must be
 * referentially stable; passing a new one starts over from the loading state.
 *
 * A failed reload drops the previous rows: these tables show who currently has access, so an error is safer than a
 * list that may be out of date.
 */
export function useReloadableRows<T>(load: () => Promise<T[]>) {
  const [state, setState] = useState<RowsState<T>>({ status: "loading", rows: [] });
  const latestRequestRef = useRef(0);
  // Starting a request makes the results of all earlier ones be ignored
  const startRequest = useCallback(() => ++latestRequestRef.current, []);

  const reload = useCallback(async () => {
    const request = startRequest();
    const result = await Result.fromThrowingAsync(load);
    if (request !== latestRequestRef.current) return;
    if (result.status === "error") {
      captureError("use-reloadable-rows", result.error);
      setState({ status: "error", rows: [] });
      return;
    }
    setState({ status: "ok", rows: result.data });
  }, [load, startRequest]);

  useEffect(() => {
    setState({ status: "loading", rows: [] });
    runAsynchronously(reload());
    return () => {
      startRequest();
    };
  }, [reload, startRequest]);

  return { ...state, reload };
}
