import type { Sql } from "postgres";
import { expect } from "vitest";

export const postMigration = async (sql: Sql) => {
  const constraints = await sql`
    SELECT conname FROM pg_constraint
    WHERE conrelid = '"ProjectApiKey"'::regclass AND convalidated AND conname IN (
      'ProjectApiKey_owner_check', 'ProjectApiKey_tenancyId_projectUserId_memberTeamId_fkey'
    )
    ORDER BY conname
  `;
  expect(constraints).toEqual([
    { conname: "ProjectApiKey_owner_check" },
    { conname: "ProjectApiKey_tenancyId_projectUserId_memberTeamId_fkey" },
  ]);
};
