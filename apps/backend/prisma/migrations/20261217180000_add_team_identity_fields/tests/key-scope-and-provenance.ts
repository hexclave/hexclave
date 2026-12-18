import { randomUUID } from "crypto";
import type { Sql } from "postgres";
import { expect } from "vitest";
import { createTeamFixture } from "../test-helpers";

export const preMigration = async (sql: Sql) => {
  const fixture = await createTeamFixture(sql);
  const { tenancyId, projectUserId, teamId } = fixture;
  const authorizationCode = randomUUID();
  await sql`
    INSERT INTO "ProjectApiKey" (
      "tenancyId", "id", "secretApiKey", "updatedAt", "description", "isPublic", "projectUserId", "teamId"
    ) VALUES
      (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'personal', false, ${projectUserId}, NULL),
      (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'team', false, NULL, ${teamId}),
      (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'legacy-none', false, NULL, NULL),
      (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'legacy-both', false, ${projectUserId}, ${teamId})
  `;
  await sql`
    INSERT INTO "ProjectUserAuthorizationCode" (
      "tenancyId", "projectUserId", "authorizationCode", "redirectUri", "expiresAt",
      "codeChallenge", "codeChallengeMethod", "newUser", "updatedAt"
    ) VALUES (
      ${tenancyId}, ${projectUserId}, ${authorizationCode}, 'https://example.com/callback', NOW() + INTERVAL '1 minute',
      'challenge', 'S256', false, NOW()
    )
  `;
  return { ...fixture, authorizationCode };
};

export const postMigration = async (sql: Sql, ctx: Awaited<ReturnType<typeof preMigration>>) => {
  const { tenancyId, projectUserId, teamId, otherTeamId, authorizationCode } = ctx;
  const membership = async () => (await sql`
    SELECT "membershipId" FROM "TeamMember" WHERE "tenancyId" = ${tenancyId} AND "projectUserId" = ${projectUserId} AND "teamId" = ${teamId}
  `)[0].membershipId;
  const legacy = await membership();
  expect(legacy).toBe("00000000-0000-0000-0000-000000000000");
  const readCode = () => sql`
    SELECT "teamSso" FROM "ProjectUserAuthorizationCode"
    WHERE "tenancyId" = ${tenancyId} AND "authorizationCode" = ${authorizationCode}
  `;
  expect(await readCode()).toEqual([{ teamSso: null }]);
  const teamSso = { providerId: "oidc", subject: "subject", verifiedEmail: null, providerFingerprint: "fingerprint" };
  await sql`
    UPDATE "ProjectUserAuthorizationCode" SET "teamSso" = ${sql.json(teamSso)}
    WHERE "tenancyId" = ${tenancyId} AND "authorizationCode" = ${authorizationCode}
  `;
  expect(await readCode()).toEqual([{ teamSso }]);

  const readKeys = () => sql`
    SELECT "description", "memberTeamId" FROM "ProjectApiKey" WHERE "tenancyId" = ${tenancyId} ORDER BY "description"
  `;
  const legacyKeys = [{ description: "personal", memberTeamId: null }, { description: "team", memberTeamId: null }];
  const historicalKeys = [
    { description: "legacy-both", memberTeamId: null }, { description: "legacy-none", memberTeamId: null }, ...legacyKeys,
  ];
  expect(await readKeys()).toEqual(historicalKeys);

  const revoked = await sql`
    UPDATE "ProjectApiKey" SET "manuallyRevokedAt" = NOW(), "updatedAt" = NOW()
    WHERE "tenancyId" = ${tenancyId} AND description IN ('legacy-none', 'legacy-both')
    RETURNING "manuallyRevokedAt"
  `;
  expect(revoked).toHaveLength(2);
  for (const row of revoked) expect(row.manuallyRevokedAt).not.toBeNull();
  await expect(sql`
    UPDATE "ProjectApiKey" SET "projectUserId" = NULL WHERE "tenancyId" = ${tenancyId} AND description = 'personal'
  `).rejects.toThrow(/ProjectApiKey_unscoped_owner_check/);

  const addKey = (user: string | null, team: string | null, scope: string | null) => sql`
    INSERT INTO "ProjectApiKey" (
      "tenancyId", "id", "secretApiKey", "updatedAt", "description", "isPublic", "projectUserId", "teamId", "memberTeamId"
    ) VALUES (${tenancyId}, ${randomUUID()}, ${randomUUID()}, NOW(), 'scoped', false, ${user}, ${team}, ${scope})
  `;
  await expect(addKey(null, null, null)).rejects.toThrow(/ProjectApiKey_unscoped_owner_check/);
  await expect(addKey(projectUserId, teamId, null)).rejects.toThrow(/ProjectApiKey_unscoped_owner_check/);
  await expect(addKey(null, null, teamId)).rejects.toThrow(/ProjectApiKey_owner_check/);
  await expect(addKey(projectUserId, teamId, teamId)).rejects.toThrow(/ProjectApiKey_owner_check/);
  await expect(addKey(null, teamId, teamId)).rejects.toThrow(/ProjectApiKey_owner_check/);
  await expect(addKey(projectUserId, null, otherTeamId)).rejects.toThrow(/ProjectApiKey_tenancyId_projectUserId_memberTeamId_fkey/);

  await sql`
    INSERT INTO "TeamMember" ("tenancyId", "projectUserId", "teamId", "updatedAt")
    VALUES (${tenancyId}, ${projectUserId}, ${otherTeamId}, NOW())
  `;
  await addKey(projectUserId, null, teamId);
  await addKey(projectUserId, null, otherTeamId);
  await sql`
    DELETE FROM "TeamMember" WHERE "tenancyId" = ${tenancyId} AND "projectUserId" = ${projectUserId} AND "teamId" = ${teamId}
  `;
  await sql`INSERT INTO "TeamMember" ("tenancyId", "projectUserId", "teamId", "updatedAt") VALUES (${tenancyId}, ${projectUserId}, ${teamId}, NOW())`;
  expect(await membership()).not.toBe(legacy);
  expect(await readKeys()).toEqual([...historicalKeys.slice(0, -1), { description: "scoped", memberTeamId: otherTeamId }, legacyKeys[1]]);
};
