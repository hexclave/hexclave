import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import type { Sql } from "postgres";
import { expect } from "vitest";

export const preMigration = async (sql: Sql) => {
  const tenancyId = randomUUID();
  const matchingUserId = randomUUID();
  const otherUserId = randomUUID();
  for (const [projectUserId, displayName, email] of [
    [matchingUserId, "Alice Smith", "alice.smith@example.com"],
    [otherUserId, "Bob Jones", "bob@example.com"],
  ] as const) {
    await sql`
      INSERT INTO "ProjectUser" ("projectUserId", "tenancyId", "mirroredProjectId", "mirroredBranchId", "displayName", "updatedAt")
      VALUES (${projectUserId}, ${tenancyId}, 'trgm-test-project', 'main', ${displayName}, now())
    `;
    await sql`
      INSERT INTO "ContactChannel" ("id", "projectUserId", "tenancyId", "type", "isPrimary", "isVerified", "value", "usedForAuth", "updatedAt")
      VALUES (${randomUUID()}, ${projectUserId}, ${tenancyId}, 'EMAIL', 'TRUE', true, ${email}, 'TRUE', now())
    `;
  }
  return { tenancyId, matchingUserId };
};

export const postMigration = async (sql: Sql, fixture: Awaited<ReturnType<typeof preMigration>>) => {
  const indexes = await sql<{ indexdef: string, indisvalid: boolean, indisready: boolean }[]>`
    SELECT pg_get_indexdef(index_relation.oid) AS indexdef, index_metadata.indisvalid, index_metadata.indisready
    FROM pg_index index_metadata
    JOIN pg_class index_relation ON index_relation.oid = index_metadata.indexrelid
    JOIN pg_class table_relation ON table_relation.oid = index_metadata.indrelid
    WHERE table_relation.relnamespace = current_schema()::regnamespace
      AND table_relation.relname = 'ContactChannel'
      AND index_relation.relname = 'ContactChannel_value_trgm_idx'
  `;
  expect(indexes).toHaveLength(1);
  expect(indexes[0]).toMatchObject({ indisvalid: true, indisready: true });
  expect(indexes[0].indexdef).toMatch(/USING gin \(value (public\.)?gin_trgm_ops\)/);

  const searchCondition = `"value" ILIKE ('%' || 'ICE.SMITH@EXAMPLE' || '%')`;
  await sql.begin(async (tx) => {
    await tx`SET LOCAL enable_seqscan = off`;
    await tx`SET LOCAL enable_indexscan = off`;
    await tx`SET LOCAL enable_indexonlyscan = off`;
    const plan = await tx.unsafe(`EXPLAIN SELECT "projectUserId" FROM "ContactChannel" WHERE ${searchCondition}`);
    expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain("ContactChannel_value_trgm_idx");
  });
  const rows = await sql.unsafe(`SELECT "projectUserId" FROM "ContactChannel" WHERE "tenancyId" = '${fixture.tenancyId}' AND ${searchCondition}`);
  expect(rows.map((row) => row.projectUserId)).toEqual([fixture.matchingUserId]);

  await sql`
    UPDATE pg_index SET indisvalid = false
    WHERE indexrelid = (
      SELECT idx.oid FROM pg_class idx
      JOIN pg_namespace n ON n.oid = idx.relnamespace
      WHERE n.nspname = current_schema() AND idx.relname = 'ContactChannel_value_trgm_idx'
    )
  `;
  const schema = (await sql<{ schema: string }[]>`SELECT current_schema() AS schema`)[0].schema;
  const migrationSql = fs.readFileSync(path.join(__dirname, "..", "migration.sql"), "utf8");
  for (const statement of migrationSql.split("SPLIT_STATEMENT_SENTINEL")) {
    await sql.unsafe(statement.replaceAll("/* SCHEMA_NAME_SENTINEL */", `"${schema.replaceAll('"', '""')}"`));
  }
  const rebuilt = await sql`
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = idx.relnamespace
    WHERE n.nspname = current_schema() AND idx.relname = 'ContactChannel_value_trgm_idx'
      AND i.indisvalid AND i.indisready
  `;
  expect(rebuilt).toHaveLength(1);
  const leftovers = await sql`
    SELECT 1 FROM pg_class idx
    JOIN pg_namespace n ON n.oid = idx.relnamespace
    WHERE n.nspname = current_schema() AND idx.relname = 'ContactChannel_value_trgm_idx_invalid'
  `;
  expect(leftovers).toHaveLength(0);

  await sql`CREATE INDEX "ContactChannel_value_trgm_idx_invalid" ON "ContactChannel" ("tenancyId")`;
  const statements = migrationSql.split("SPLIT_STATEMENT_SENTINEL");
  await expect(sql.unsafe(statements[0])).rejects.toThrow(/refusing to drop it/);
  const foreignIndex = await sql`
    SELECT 1 FROM pg_class idx
    JOIN pg_namespace n ON n.oid = idx.relnamespace
    WHERE n.nspname = current_schema() AND idx.relname = 'ContactChannel_value_trgm_idx_invalid'
  `;
  expect(foreignIndex).toHaveLength(1);
  await sql`DROP INDEX "ContactChannel_value_trgm_idx_invalid"`;
};
