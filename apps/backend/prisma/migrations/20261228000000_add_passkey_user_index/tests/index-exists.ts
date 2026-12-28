import type { Sql } from "postgres";
import { expect } from "vitest";

const INDEX_NAME = "PasskeyAuthMethod_tenancyId_projectUserId_idx";

export const preMigration = async (sql: Sql) => {
  // Simulate the leftover of a previously failed CREATE INDEX CONCURRENTLY run, which the migration must rebuild
  await sql.unsafe(`CREATE INDEX "${INDEX_NAME}" ON "PasskeyAuthMethod"("tenancyId", "projectUserId")`);
  await sql.unsafe(`UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"${INDEX_NAME}"'::regclass`);
};

export const postMigration = async (sql: Sql) => {
  const rows = await sql`
    SELECT i.indisvalid, i.indisready, i.indisunique, pg_get_indexdef(i.indexrelid) AS indexdef
    FROM pg_index i
    WHERE i.indexrelid = ${`"${INDEX_NAME}"`}::regclass
  `;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ indisvalid: true, indisready: true, indisunique: false });
  expect(rows[0].indexdef).toContain('USING btree ("tenancyId", "projectUserId")');
};
