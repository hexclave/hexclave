import { randomUUID } from "crypto";
import type { Sql } from "postgres";

export async function createTeamFixture(sql: Sql, projectUserId: string = randomUUID()) {
  const projectId = `test-${randomUUID()}`;
  const tenancyId = randomUUID();
  const teamId = randomUUID();
  const otherTeamId = randomUUID();

  await sql`
    INSERT INTO "Project" ("id", "updatedAt", "displayName", "isProductionMode")
    VALUES (${projectId}, NOW(), 'Test', false)
  `;
  await sql`
    INSERT INTO "Tenancy" ("id", "projectId", "branchId", "hasNoOrganization", "updatedAt")
    VALUES (${tenancyId}, ${projectId}, 'main', 'TRUE', NOW())
  `;
  await sql`
    INSERT INTO "ProjectUser" ("tenancyId", "projectUserId", "mirroredProjectId", "mirroredBranchId", "updatedAt")
    VALUES (${tenancyId}, ${projectUserId}, ${projectId}, 'main', NOW())
  `;
  await sql`
    INSERT INTO "Team" ("tenancyId", "teamId", "mirroredProjectId", "mirroredBranchId", "displayName", "updatedAt")
    VALUES
      (${tenancyId}, ${teamId}, ${projectId}, 'main', 'First', NOW()),
      (${tenancyId}, ${otherTeamId}, ${projectId}, 'main', 'Second', NOW())
  `;
  await sql`
    INSERT INTO "TeamMember" ("tenancyId", "projectUserId", "teamId", "updatedAt")
    VALUES (${tenancyId}, ${projectUserId}, ${teamId}, NOW())
  `;

  return { tenancyId, projectUserId, teamId, otherTeamId };
}
