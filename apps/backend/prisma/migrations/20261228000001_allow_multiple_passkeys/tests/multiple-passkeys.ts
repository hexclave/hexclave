import { randomUUID } from "crypto";
import type { Sql } from "postgres";
import { expect } from "vitest";
import { createTeamFixture } from "../../20261217180000_add_team_identity_fields/test-helpers";

const addPasskey = async (sql: Sql, tenancyId: string, projectUserId: string) => {
  const authMethodId = randomUUID();
  await sql`
    INSERT INTO "AuthMethod" ("tenancyId", "id", "projectUserId", "updatedAt")
    VALUES (${tenancyId}, ${authMethodId}, ${projectUserId}, NOW())
  `;
  await sql`
    INSERT INTO "PasskeyAuthMethod" (
      "tenancyId", "authMethodId", "projectUserId", "credentialId", "publicKey", "userHandle", "transports", "credentialDeviceType", "counter", "updatedAt"
    ) VALUES (
      ${tenancyId}, ${authMethodId}, ${projectUserId}, ${authMethodId}, 'public-key', ${authMethodId}, '{}', 'multiDevice', 0, NOW()
    )
  `;
  return authMethodId;
};

export const preMigration = async (sql: Sql) => {
  const { tenancyId, projectUserId } = await createTeamFixture(sql);
  const existingId = await addPasskey(sql, tenancyId, projectUserId);
  await expect(addPasskey(sql, tenancyId, projectUserId)).rejects.toThrow(/PasskeyAuthMethod_tenancyId_projectUserId_key/);
  return { tenancyId, projectUserId, existingId };
};

export const postMigration = async (sql: Sql, { tenancyId, projectUserId, existingId }: Awaited<ReturnType<typeof preMigration>>) => {
  const newId = await addPasskey(sql, tenancyId, projectUserId);
  const rows = await sql`
    SELECT "authMethodId" FROM "PasskeyAuthMethod" WHERE "tenancyId" = ${tenancyId} AND "projectUserId" = ${projectUserId}
  `;
  expect(new Set(rows.map((row) => row.authMethodId))).toEqual(new Set([existingId, newId]));
};
