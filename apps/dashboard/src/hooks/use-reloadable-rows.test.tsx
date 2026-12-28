// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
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

it("reloads the current loader's rows when called through a reload from before the loader changed", async () => {
  let secondRows = ["second"];
  const loadFirst = async () => ["first"];
  const loadSecond = async () => secondRows;
  const { result, rerender } = renderHook(({ load }) => useReloadableRows(load), { initialProps: { load: loadFirst } });
  await waitFor(() => expect(result.current.rows).toEqual(["first"]));
  const oldReload = result.current.reload;

  rerender({ load: loadSecond });
  await waitFor(() => expect(result.current.rows).toEqual(["second"]));
  secondRows = ["second, updated"];
  await act(async () => await oldReload());
  expect(result.current).toMatchObject({ status: "ok", rows: ["second, updated"] });
});
