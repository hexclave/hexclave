import fs from "fs";
import path from "path";
import type { Sql } from "postgres";
import { expect } from "vitest";

const refreshTokenIndex = "OAuthToken_tenancyId_oauthAccountId_idx";
const accessTokenIndex = "OAuthAccessToken_tenancyId_oauthAccountId_idx";

async function indexes(sql: Sql) {
  return await sql<{ name: string, table_name: string, oid: number, valid: boolean, keys: string[] }[]>`
    SELECT idx.relname AS name, tbl.relname AS table_name, idx.oid,
           i.indisvalid AND i.indisready AS valid,
           ARRAY(SELECT pg_get_indexdef(idx.oid, n, false) FROM generate_series(1, i.indnkeyatts) AS n) AS keys
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    WHERE ns.nspname = current_schema() AND idx.relname IN (${refreshTokenIndex}, ${accessTokenIndex})
  `;
}

async function invalidateAccessTokenIndex(sql: Sql) {
  await sql`UPDATE pg_index SET indisvalid = false WHERE indexrelid = quote_ident(${accessTokenIndex})::regclass`;
}

export const preMigration = async (sql: Sql) => {
  // Run just the initial transaction: concurrent builds cannot run inside a test transaction.
  // Each expected failure rolls back the conflicting object before the next case.
  const migrationSql = fs.readFileSync(path.join(__dirname, "..", "migration.sql"), "utf8");
  const [preflight] = migrationSql.split("-- RUN_OUTSIDE_TRANSACTION_SENTINEL");
  for (const definition of [
    'ON "OAuthAccessToken" ("tenancyId", "oauthAccountId")',
    'ON "OAuthToken" ("oauthAccountId", "tenancyId")',
    'ON "OAuthToken" ("tenancyId", "oauthAccountId") WHERE "isValid"',
    'ON "OAuthToken" ("tenancyId", "oauthAccountId", "isValid")',
  ]) {
    await expect(sql.begin(async tx => {
      await tx.unsafe(`CREATE INDEX "${refreshTokenIndex}" ${definition}`);
      await tx.unsafe(preflight);
    })).rejects.toThrow(`Relation ${refreshTokenIndex} has an unexpected definition`);
  }
  await expect(sql.begin(async tx => {
    await tx`CREATE INDEX ${tx(accessTokenIndex)} ON "OAuthAccessToken" ("oauthAccountId")`;
    await invalidateAccessTokenIndex(tx);
    await tx.unsafe(preflight);
  })).rejects.toThrow(`Relation ${accessTokenIndex} has an unexpected definition`);

  // Simulate interruption after the first build succeeded and the second left an invalid index.
  await sql`CREATE INDEX ${sql(refreshTokenIndex)} ON "OAuthToken" ("tenancyId", "oauthAccountId")`;
  await sql`CREATE INDEX ${sql(accessTokenIndex)} ON "OAuthAccessToken" ("tenancyId", "oauthAccountId")`;
  await invalidateAccessTokenIndex(sql);
  return await indexes(sql);
};

export const postMigration = async (sql: Sql, before: Awaited<ReturnType<typeof indexes>>) => {
  const after = await indexes(sql);
  expect(after).toHaveLength(2);
  for (const [name, table] of [[refreshTokenIndex, "OAuthToken"], [accessTokenIndex, "OAuthAccessToken"]]) {
    const index = after.find(row => row.name === name);
    expect(index).toMatchObject({ name, table_name: table, valid: true, keys: ['"tenancyId"', '"oauthAccountId"'] });
    const original = before.find(row => row.name === name);
    expect(index?.oid === original?.oid).toBe(name === refreshTokenIndex);
  }
};
