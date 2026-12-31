import { randomUUID } from "crypto";
import type { Sql } from "postgres";
import { expect } from "vitest";
import { createTeamFixture } from "../../20261217180000_add_team_identity_fields/test-helpers";

export const preMigration = async (sql: Sql) => {
  const { tenancyId, projectUserId } = await createTeamFixture(sql);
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
  return { tenancyId, authMethodId };
};

export const postMigration = async (sql: Sql, { tenancyId, authMethodId }: Awaited<ReturnType<typeof preMigration>>) => {
  const getPasskeys = async () => await sql`
    SELECT "displayName", "publicKey" FROM "PasskeyAuthMethod" WHERE "tenancyId" = ${tenancyId} AND "authMethodId" = ${authMethodId}
  `;
  expect([...await getPasskeys()]).toEqual([{ displayName: null, publicKey: "public-key" }]);

  await sql`UPDATE "PasskeyAuthMethod" SET "displayName" = 'Work laptop' WHERE "tenancyId" = ${tenancyId} AND "authMethodId" = ${authMethodId}`;
  expect([...await getPasskeys()]).toEqual([{ displayName: "Work laptop", publicKey: "public-key" }]);
};
