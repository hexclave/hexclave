import { randomUUID } from "crypto";
import type { Sql } from "postgres";
import { expect } from "vitest";
import { createTeamFixture } from "../../20261217180000_add_team_identity_fields/test-helpers";

export const postMigration = async (sql: Sql) => {
  const { tenancyId, projectUserId, teamId, otherTeamId } = await createTeamFixture(sql);
  const other = await createTeamFixture(sql, projectUserId);
  const addSession = async (tenant: string, owner: string) => {
    const id = randomUUID();
    await sql`
      INSERT INTO "ProjectUserRefreshToken" ("tenancyId", "projectUserId", "id", "refreshToken", "updatedAt")
      VALUES (${tenant}, ${owner}, ${id}, ${randomUUID()}, NOW())
    `;
    return id;
  };
  const grant = (team: string, session: string) => sql`
    INSERT INTO "TeamIdentityGrant" ("tenancyId", "teamId", "projectUserId", "refreshTokenId")
    VALUES (${tenancyId}, ${team}, ${projectUserId}, ${session})
  `;
  const grants = () => sql`SELECT "teamId", "refreshTokenId" FROM "TeamIdentityGrant" WHERE "tenancyId" = ${tenancyId}`;

  const firstSession = await addSession(tenancyId, projectUserId);
  const secondSession = await addSession(tenancyId, projectUserId);
  const wrongOwner = await addSession(tenancyId, randomUUID());
  const wrongTenancy = await addSession(other.tenancyId, projectUserId);
  await expect(grant(teamId, firstSession)).rejects.toThrow(/TeamIdentityGrant_tenancyId_teamId_fkey/);
  await sql`
    INSERT INTO "TeamIdentity" ("tenancyId", "teamId", "providerId", "providerFingerprint", "updatedAt")
    VALUES (${tenancyId}, ${teamId}, 'first', 'first-fingerprint', NOW()),
           (${tenancyId}, ${otherTeamId}, 'second', 'second-fingerprint', NOW())
  `;
  await expect(grant(otherTeamId, firstSession)).rejects.toThrow(/TeamIdentityGrant_tenancyId_projectUserId_teamId_fkey/);
  await expect(grant(teamId, wrongOwner)).rejects.toThrow(/TeamIdentityGrant_tenancyId_refreshTokenId_projectUserId_fkey/);
  await expect(grant(teamId, wrongTenancy)).rejects.toThrow(/TeamIdentityGrant_tenancyId_refreshTokenId_projectUserId_fkey/);
  await grant(teamId, firstSession);
  await expect(grant(teamId, firstSession)).rejects.toThrow(/TeamIdentityGrant_pkey/);
  await grant(teamId, secondSession);
  await sql`DELETE FROM "ProjectUserRefreshToken" WHERE "tenancyId" = ${tenancyId} AND "id" = ${firstSession}`;
  expect(await grants()).toEqual([{ teamId, refreshTokenId: secondSession }]);

  await sql`
    INSERT INTO "TeamMember" ("tenancyId", "projectUserId", "teamId", "updatedAt")
    VALUES (${tenancyId}, ${projectUserId}, ${otherTeamId}, NOW())
  `;
  await grant(otherTeamId, secondSession);
  await sql`
    INSERT INTO "TeamDirectoryUser" ("tenancyId", "teamId", "id", "userName", "projectUserId", "subject", "active", "updatedAt")
    VALUES (${tenancyId}, ${teamId}, ${randomUUID()}, 'user@example.com', ${projectUserId}, 'bound', false, NOW())
  `;
  await sql`
    DELETE FROM "TeamMember" WHERE "tenancyId" = ${tenancyId} AND "projectUserId" = ${projectUserId} AND "teamId" = ${teamId}
  `;
  expect(await grants()).toEqual([{ teamId: otherTeamId, refreshTokenId: secondSession }]);
  expect(await sql`
    SELECT "active", "projectUserId", "subject" FROM "TeamDirectoryUser" WHERE "tenancyId" = ${tenancyId} AND "teamId" = ${teamId}
  `).toEqual([{ active: false, projectUserId, subject: "bound" }]);

  await sql`DELETE FROM "TeamIdentity" WHERE "tenancyId" = ${tenancyId} AND "teamId" = ${otherTeamId}`;
  expect(await grants()).toHaveLength(0);
  expect(await sql`SELECT "teamId" FROM "TeamMember" WHERE "tenancyId" = ${tenancyId}`).toEqual([{ teamId: otherTeamId }]);
};
