import { randomUUID } from "node:crypto";
import { createTeamFixture } from "../../20261217180000_add_team_identity_fields/test-helpers";
import type { Sql } from "postgres";
import { expect } from "vitest";

export const preMigration = async (sql: Sql) => {
  const { tenancyId, projectUserId, teamId } = await createTeamFixture(sql);
  await sql`INSERT INTO "ProjectApiKey" ("tenancyId", id, "secretApiKey", "updatedAt", description, "isPublic", "projectUserId", "teamId") VALUES
    (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'legacy', false, NULL, NULL),
    (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'legacy', false, ${projectUserId}, ${teamId})`;
  return { tenancyId };
};

export const postMigration = async (sql: Sql, { tenancyId }: Awaited<ReturnType<typeof preMigration>>) => {
  expect(await sql`SELECT id FROM "ProjectApiKey" WHERE "tenancyId" = ${tenancyId} AND "memberTeamId" IS NULL`).toHaveLength(2);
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
