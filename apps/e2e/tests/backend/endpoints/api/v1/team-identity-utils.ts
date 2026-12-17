import { expect } from "vitest";
import { niceBackendFetch } from "../../../backend-helpers";

export async function getIdentityVersion(path: string): Promise<string> {
  const response = await niceBackendFetch(path, { accessType: "server" });
  expect(response.status).toBe(200);
  expect(response.body.version).toEqual(expect.any(String));
  return response.body.version;
}
