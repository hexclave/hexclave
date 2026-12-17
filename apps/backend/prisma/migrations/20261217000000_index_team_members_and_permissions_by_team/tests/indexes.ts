import fs from "fs";
import path from "path";
import type { Sql } from "postgres";
import { expect } from "vitest";

const memberIndex = "TeamMember_tenancyId_teamId_idx";
const permissionIndex = "TeamMemberDirectPermission_tenancyId_teamId_idx";

async function indexes(sql: Sql) {
  return await sql<{ name: string, table_name: string, oid: number, valid: boolean, keys: string[] }[]>`
    SELECT idx.relname AS name, tbl.relname AS table_name, idx.oid,
           i.indisvalid AND i.indisready AS valid,
           ARRAY(SELECT pg_get_indexdef(idx.oid, n, false) FROM generate_series(1, i.indnkeyatts) AS n) AS keys
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    WHERE ns.nspname = current_schema() AND idx.relname IN (${memberIndex}, ${permissionIndex})
  `;
}

export const preMigration = async (sql: Sql) => {
  // Run just the initial transaction: concurrent builds cannot run inside a test transaction.
  // Each expected failure rolls back the conflicting object before the next case.
  const migrationSql = fs.readFileSync(path.join(__dirname, "..", "migration.sql"), "utf8");
  const [preflight] = migrationSql.split("-- RUN_OUTSIDE_TRANSACTION_SENTINEL");
  for (const definition of [
    'ON "TeamMemberDirectPermission" ("tenancyId", "teamId")',
    'ON "TeamMember" ("teamId", "tenancyId")',
    'ON "TeamMember" ("tenancyId", "teamId") WHERE "teamId" IS NOT NULL',
  ]) {
    await expect(sql.begin(async tx => {
      await tx.unsafe(`CREATE INDEX "${memberIndex}" ${definition}`);
      await tx.unsafe(preflight);
    })).rejects.toThrow(`Relation ${memberIndex} has an unexpected definition`);
  }
  await expect(sql.begin(async tx => {
    await tx`CREATE INDEX "TeamMemberDirectPermission_tenancyId_teamId_idx" ON "TeamMemberDirectPermission" ("teamId")`;
    await tx`UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"TeamMemberDirectPermission_tenancyId_teamId_idx"'::regclass`;
    await tx.unsafe(preflight);
  })).rejects.toThrow(`Relation ${permissionIndex} has an unexpected definition`);

  // Simulate interruption after the first build succeeded and the second left an invalid index.
  await sql`CREATE INDEX "TeamMember_tenancyId_teamId_idx" ON "TeamMember" ("tenancyId", "teamId")`;
  await sql`CREATE INDEX "TeamMemberDirectPermission_tenancyId_teamId_idx" ON "TeamMemberDirectPermission" ("tenancyId", "teamId")`;
  await sql`UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"TeamMemberDirectPermission_tenancyId_teamId_idx"'::regclass`;
  return await indexes(sql);
};

export const postMigration = async (sql: Sql, before: Awaited<ReturnType<typeof indexes>>) => {
  const after = await indexes(sql);
  expect(after).toHaveLength(2);
  for (const [name, table] of [[memberIndex, "TeamMember"], [permissionIndex, "TeamMemberDirectPermission"]]) {
    const index = after.find(row => row.name === name);
    expect(index).toMatchObject({ name, table_name: table, valid: true, keys: ['"tenancyId"', '"teamId"'] });
    const original = before.find(row => row.name === name);
    expect(index?.oid === original?.oid).toBe(name === memberIndex);
  }
};
