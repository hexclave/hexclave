// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useReloadableRows } from "./use-reloadable-rows";

afterEach(cleanup);

it("never returns the previous loader's rows after the loader changes", async () => {
  const loadFirst = async () => ["first"];
  const loadSecond = async () => ["second"];
  const renders: { isSecond: boolean, rows: string[] }[] = [];
  const { result, rerender } = renderHook(({ load }) => {
    const state = useReloadableRows(load);
    renders.push({ isSecond: load === loadSecond, rows: state.rows });
    return state;
  }, { initialProps: { load: loadFirst } });
  await waitFor(() => expect(result.current.rows).toEqual(["first"]));

  rerender({ load: loadSecond });
  expect(result.current.status).toBe("loading");
  await waitFor(() => expect(result.current.rows).toEqual(["second"]));
  expect(renders.filter(({ isSecond, rows }) => isSecond && rows.includes("first"))).toEqual([]);
});
