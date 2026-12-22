import { randomUUID } from "node:crypto";
import { DEFAULT_DB_SYNC_MAPPINGS } from "@hexclave/shared/dist/config/db-sync-mappings";
import { expect, it } from "vitest";
import { globalPrismaClient, retryTransaction } from "@/prisma-client";
import { getSoleTenancyFromProjectBranch } from "./tenancies";

it("keeps recreated team members and grants when their old deletions are sequenced last", async () => {
  const tenancyId = (await getSoleTenancyFromProjectBranch("internal", "main")).id;
  const userId = randomUUID();
  const teamId = randomUUID();
  await retryTransaction(globalPrismaClient, async (tx) => {
    // Isolate the source queries from the running sequencer and other tests.
    await tx.$executeRaw`CREATE TEMP TABLE "TeamMember" ON COMMIT DROP AS SELECT * FROM "TeamMember" WITH NO DATA`;
    await tx.$executeRaw`CREATE TEMP TABLE "TeamMemberDirectPermission" ON COMMIT DROP AS SELECT * FROM "TeamMemberDirectPermission" WITH NO DATA`;
    await tx.$executeRaw`CREATE TEMP TABLE "DeletedRow" ON COMMIT DROP AS SELECT * FROM "DeletedRow" WITH NO DATA`;
    await tx.$executeRaw`
      INSERT INTO "TeamMember" ("tenancyId", "teamId", "projectUserId", "sequenceId")
      VALUES (${tenancyId}::uuid, ${teamId}::uuid, ${userId}::uuid, 1)`;
    await tx.$executeRaw`
      INSERT INTO "TeamMemberDirectPermission" ("tenancyId", "teamId", "projectUserId", "permissionId", "sequenceId")
      VALUES (${tenancyId}::uuid, ${teamId}::uuid, ${userId}::uuid, 'read', 2)`;
    await tx.$executeRaw`
      INSERT INTO "DeletedRow" ("tenancyId", "tableName", "primaryKey", "sequenceId")
      SELECT ${tenancyId}::uuid, kind, jsonb_build_object('teamId', ${teamId}::uuid, 'projectUserId', uid, 'permissionId', perm), seq
      FROM (VALUES
        ('TeamMember', ${userId}::uuid, NULL, 3),
        ('TeamMemberDirectPermission', ${userId}::uuid, 'read', 4),
        ('TeamMember', gen_random_uuid(), NULL, 5),
        ('TeamMemberDirectPermission', ${userId}::uuid, 'write', 6)
      ) AS d(kind, uid, perm, seq)`;

    for (const [mapping, live, deleted] of [
      [DEFAULT_DB_SYNC_MAPPINGS.team_member_profiles, 1n, 5n],
      [DEFAULT_DB_SYNC_MAPPINGS.team_permissions, 2n, 6n],
    ] as const) {
      for (const query of [mapping.internalDbFetchQuery, mapping.internalDbFetchQueries.clickhouse]) {
        const sequences = async (cursor: bigint) => {
          const rows = await tx.$queryRawUnsafe<{ sequence_id?: bigint, sync_sequence_id?: bigint }[]>(query, tenancyId, cursor);
          return rows.map(row => row.sequence_id ?? row.sync_sequence_id);
        };
        expect(await sequences(0n)).toEqual([live, deleted]);
        expect(await sequences(2n)).toEqual([deleted]);
      }
    }
  });
});
