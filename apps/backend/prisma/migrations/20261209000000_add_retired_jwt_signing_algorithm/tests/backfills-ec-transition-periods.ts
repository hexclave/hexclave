import { randomUUID } from "crypto";
import type { Sql } from "postgres";
import { expect } from "vitest";

export const preMigration = async (sql: Sql) => {
  const createProject = async (projectConfigOverride: unknown) => {
    const projectId = `test-${randomUUID()}`;
    await sql`
      INSERT INTO "Project" ("id", "createdAt", "updatedAt", "displayName", "description", "isProductionMode", "projectConfigOverride")
      VALUES (${projectId}, NOW(), NOW(), 'Test', '', false, ${sql.json(projectConfigOverride as any)})
    `;
    return projectId;
  };
  return {
    unconfiguredProjectId: await createProject({}),
    dottedEs384ProjectId: await createProject({ "project.jwtSigningAlgorithm": "ES384" }),
    nestedRs256ProjectId: await createProject({ project: { jwtSigningAlgorithm: "RS256" } }),
  };
};

export const postMigration = async (sql: Sql, ctx: Awaited<ReturnType<typeof preMigration>>) => {
  const getRetired = async (projectId: string) => {
    const rows = await sql`
      SELECT "algorithm", EXTRACT(EPOCH FROM ("acceptedUntil" - (NOW() AT TIME ZONE 'UTC'))) AS "secondsLeft"
      FROM "RetiredJwtSigningAlgorithm"
      WHERE "keyScope" = ${`project:${projectId}`}
      ORDER BY "algorithm"
    `;
    for (const row of rows) {
      expect(Number(row.secondsLeft)).toBeGreaterThan(14 * 60);
      expect(Number(row.secondsLeft)).toBeLessThanOrEqual(15 * 60);
    }
    return rows.map((row) => row.algorithm);
  };

  // projects that never configured an algorithm only ever accepted ES256, so nothing needs a transition period
  expect(await getRetired(ctx.unconfiguredProjectId)).toEqual([]);
  // projects with a configured algorithm accepted all EC algorithms before
  expect(await getRetired(ctx.dottedEs384ProjectId)).toEqual(["ES256", "ES512"]);
  expect(await getRetired(ctx.nestedRs256ProjectId)).toEqual(["ES256", "ES384", "ES512"]);
};
