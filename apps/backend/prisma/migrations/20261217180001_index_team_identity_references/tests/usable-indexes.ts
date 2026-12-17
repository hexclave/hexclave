import type { Sql } from "postgres";
import { expect } from "vitest";

export const preMigration = async (sql: Sql) => {
  await sql`
    CREATE UNIQUE INDEX "ProjectUserRefreshToken_tenancyId_id_projectUserId_key"
    ON "ProjectUserRefreshToken"("tenancyId", "id", "projectUserId")
  `;
  await sql`
    UPDATE pg_index SET indisvalid = false
    WHERE indexrelid = '"ProjectUserRefreshToken_tenancyId_id_projectUserId_key"'::regclass
  `;
};

export const postMigration = async (sql: Sql) => {
  const indexes = await sql`
    SELECT index_relation.relname AS name, index_metadata.indisunique AS "isUnique"
    FROM pg_index index_metadata
    JOIN pg_class index_relation ON index_relation.oid = index_metadata.indexrelid
    WHERE index_metadata.indisvalid AND index_metadata.indisready AND index_metadata.indexrelid IN (
      '"ProjectApiKey_tenancyId_memberTeamId_projectUserId_idx"'::regclass,
      '"ProjectUserRefreshToken_tenancyId_id_projectUserId_key"'::regclass
    )
    ORDER BY name
  `;
  expect(indexes).toEqual([
    { name: "ProjectApiKey_tenancyId_memberTeamId_projectUserId_idx", isUnique: false },
    { name: "ProjectUserRefreshToken_tenancyId_id_projectUserId_key", isUnique: true },
  ]);
};
