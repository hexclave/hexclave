import fs from "fs";
import path from "path";
import type { Sql } from "postgres";
import { expect } from "vitest";

const pruneIndex = "WorkflowEvent_processed_createdAt_idx";

async function pruneIndexes(sql: Sql) {
  return await sql<{ oid: number, valid: boolean, definition: string }[]>`
    SELECT idx.oid, i.indisvalid AND i.indisready AS valid, pg_get_indexdef(idx.oid) AS definition
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    WHERE ns.nspname = current_schema() AND idx.relname = ${pruneIndex}
  `;
}

export const preMigration = async (sql: Sql) => {
  // Run just the initial transaction: concurrent builds cannot run inside a test transaction.
  // Each expected failure rolls back the conflicting object before the next case.
  const migrationSql = fs.readFileSync(path.join(__dirname, "..", "migration.sql"), "utf8");
  const [preflight] = migrationSql.split("-- RUN_OUTSIDE_TRANSACTION_SENTINEL");
  for (const definition of [
    'ON "WorkflowRun" ("createdAt") WHERE "completedAt" IS NOT NULL',
    'ON "WorkflowEvent" ("createdAt")',
    'ON "WorkflowEvent" ("createdAt") WHERE "processedAt" IS NULL',
    'ON "WorkflowEvent" ("scheduledAt") WHERE "processedAt" IS NOT NULL',
    'ON "WorkflowEvent" ("createdAt", "tenancyId") WHERE "processedAt" IS NOT NULL',
    'ON "WorkflowEvent" ("createdAt" DESC) WHERE "processedAt" IS NOT NULL',
  ]) {
    await expect(sql.begin(async tx => {
      await tx.unsafe(`CREATE INDEX "${pruneIndex}" ${definition}`);
      await tx.unsafe(preflight);
    })).rejects.toThrow(`Relation ${pruneIndex} has an unexpected definition`);
  }

  // Simulate an interrupted concurrent build: the matching but invalid index must be rebuilt.
  await sql`CREATE INDEX ${sql(pruneIndex)} ON "WorkflowEvent" ("createdAt") WHERE "processedAt" IS NOT NULL`;
  await sql`UPDATE pg_index SET indisvalid = false WHERE indexrelid = quote_ident(${pruneIndex})::regclass`;
  const [before] = await pruneIndexes(sql);
  return before;
};

export const postMigration = async (sql: Sql, before: Awaited<ReturnType<typeof pruneIndexes>>[number]) => {
  const after = await pruneIndexes(sql);
  expect(after).toHaveLength(1);
  expect(after[0].valid).toBe(true);
  expect(after[0].definition).toContain('("createdAt") WHERE ("processedAt" IS NOT NULL)');
  expect(after[0].oid).not.toBe(before.oid);

  // The predicate must imply the prune query's filter, or the planner can never pick this index.
  const plan = await sql.begin(async tx => {
    await tx`SET LOCAL enable_seqscan = off`;
    return await tx.unsafe(`
      EXPLAIN SELECT "tenancyId", "id" FROM "WorkflowEvent"
      WHERE "processedAt" IS NOT NULL AND "createdAt" < NOW() - make_interval(days => 30)
      LIMIT 1000
    `);
  });
  expect(plan.map(row => row["QUERY PLAN"]).join("\n")).toContain(pruneIndex);
};
