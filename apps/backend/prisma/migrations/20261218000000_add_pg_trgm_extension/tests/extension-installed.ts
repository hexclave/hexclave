import fs from "fs";
import path from "path";
import type { Sql } from "postgres";
import { expect } from "vitest";

async function getPgTrgmSchema(sql: Sql) {
  const rows = await sql<{ schema: string }[]>`
    SELECT extnamespace::regnamespace::text AS schema FROM pg_extension WHERE extname = 'pg_trgm'
  `;
  return rows.length === 0 ? null : rows[0].schema;
}

export const postMigration = async (sql: Sql) => {
  expect(await getPgTrgmSchema(sql)).toBe("public");

  await sql.unsafe(fs.readFileSync(path.join(__dirname, "../migration.sql"), "utf8"));
  expect(await getPgTrgmSchema(sql)).toBe("public");
};
