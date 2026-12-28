import { randomUUID } from "crypto";
import type { Sql } from "postgres";
import { expect } from "vitest";
import { createTeamFixture } from "../../20261217180000_add_team_identity_fields/test-helpers";

export const postMigration = async (sql: Sql) => {
  const { tenancyId, teamId, otherTeamId, projectUserId } = await createTeamFixture(sql);
  const other = await createTeamFixture(sql);
  const tokenHash = randomUUID();
  const setProvider = (tenant: string, team: string, provider: string, hash: string | null = null) => sql`
    INSERT INTO "TeamIdentity" ("tenancyId", "teamId", "providerId", "providerFingerprint", "scimTokenHash", "updatedAt")
    VALUES (${tenant}, ${team}, ${provider}, 'fingerprint', ${hash}, NOW())
    RETURNING "requireSso", "autoJoin", "defaultPermissionIds"
  `;
  expect(await setProvider(tenancyId, teamId, "oidc", tokenHash)).toEqual([
    { requireSso: false, autoJoin: false, defaultPermissionIds: [] },
  ]);
  await expect(setProvider(tenancyId, teamId, "second")).rejects.toThrow(/TeamIdentity_pkey/);
  await expect(setProvider(tenancyId, otherTeamId, "oidc")).rejects.toThrow(/TeamIdentity_tenancyId_providerId_key/);
  await expect(setProvider(tenancyId, other.teamId, "second")).rejects.toThrow(/TeamIdentity_tenancyId_teamId_fkey/);
  await expect(setProvider(other.tenancyId, other.teamId, "oidc", tokenHash)).rejects.toThrow(/TeamIdentity_scimTokenHash_key/);
  await setProvider(other.tenancyId, other.teamId, "oidc");

  const insertUser = (team: string, userName: string, binding: { projectUserId?: string, externalId?: string, subject?: string } = {}) => sql`
    INSERT INTO "TeamDirectoryUser" (
      "tenancyId", "teamId", "id", "userName", "projectUserId", "externalId", "subject", "updatedAt"
    ) VALUES (
      ${tenancyId}, ${team}, ${randomUUID()}, ${userName}, ${binding.projectUserId ?? null},
      ${binding.externalId ?? null}, ${binding.subject ?? null}, NOW()
    ) RETURNING "active", "projectUserId", "subject"
  `;
  const userName = "first@example.com";
  const binding = { projectUserId, subject: "subject", externalId: "external" };
  await expect(insertUser(otherTeamId, userName)).rejects.toThrow(/TeamDirectoryUser_tenancyId_teamId_fkey/);
  await expect(insertUser(teamId, "First@example.com")).rejects.toThrow(/TeamDirectoryUser_userName_check/);
  await expect(insertUser(teamId, userName, { projectUserId: other.projectUserId })).rejects.toThrow(/TeamDirectoryUser_tenancyId_projectUserId_fkey/);
  expect(await insertUser(teamId, userName)).toEqual([{ active: true, projectUserId: null, subject: null }]);
  await insertUser(teamId, "staged@example.com");
  await sql`
    UPDATE "TeamDirectoryUser" SET ${sql(binding)}, "active" = false
    WHERE "tenancyId" = ${tenancyId} AND "teamId" = ${teamId} AND "userName" = ${userName}
  `;
  await expect(insertUser(teamId, userName)).rejects.toThrow(/TeamDirectoryUser_tenancyId_teamId_userName_key/);
  await expect(insertUser(teamId, "new@example.com", { projectUserId })).rejects.toThrow(/TeamDirectoryUser_tenancyId_teamId_projectUserId_key/);
  await expect(insertUser(teamId, "new@example.com", { subject: binding.subject })).rejects.toThrow(/TeamDirectoryUser_tenancyId_teamId_subject_key/);
  await expect(insertUser(teamId, "new@example.com", { externalId: binding.externalId })).rejects.toThrow(/TeamDirectoryUser_tenancyId_teamId_externalId_key/);

  await setProvider(tenancyId, otherTeamId, "second");
  await insertUser(otherTeamId, userName, binding);
  await sql`DELETE FROM "Team" WHERE "tenancyId" = ${tenancyId} AND "teamId" = ${teamId}`;
  expect(await sql`SELECT "teamId" FROM "TeamIdentity" WHERE "tenancyId" = ${tenancyId}`).toEqual([{ teamId: otherTeamId }]);
  expect(await sql`SELECT "teamId" FROM "TeamDirectoryUser" WHERE "tenancyId" = ${tenancyId}`).toEqual([{ teamId: otherTeamId }]);
  await sql`DELETE FROM "ProjectUser" WHERE "tenancyId" = ${tenancyId} AND "projectUserId" = ${projectUserId}`;
  expect(await sql`SELECT 1 FROM "TeamDirectoryUser" WHERE "tenancyId" = ${tenancyId}`).toHaveLength(0);
};
