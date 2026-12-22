import { randomUUID } from "node:crypto";
import { DEFAULT_DB_SYNC_MAPPINGS } from "@hexclave/shared/dist/config/db-sync-mappings";
import { expect, it } from "vitest";
import { globalPrismaClient, retryTransaction } from "@/prisma-client";
import { isTeamSyncCheckpoint } from "./external-db-sync";
import { getSoleTenancyFromProjectBranch } from "./tenancies";

it("keeps recreated team members and grants when their old deletions are sequenced last", async () => {
  const tenancyId = (await getSoleTenancyFromProjectBranch("internal", "main")).id;
  const userId = randomUUID();
  const pendingUserId = randomUUID();
  const teamId = randomUUID();
  await retryTransaction(globalPrismaClient, async (tx) => {
    // Isolate the source queries from the running sequencer and other tests.
    await tx.$executeRaw`CREATE TEMP TABLE "TeamMember" ON COMMIT DROP AS SELECT * FROM "TeamMember" WITH NO DATA`;
    await tx.$executeRaw`CREATE TEMP TABLE "TeamMemberDirectPermission" ON COMMIT DROP AS SELECT * FROM "TeamMemberDirectPermission" WITH NO DATA`;
    await tx.$executeRaw`CREATE TEMP TABLE "DeletedRow" ON COMMIT DROP AS SELECT * FROM "DeletedRow" WITH NO DATA`;
    await tx.$executeRaw`
      INSERT INTO "TeamMember" ("tenancyId", "teamId", "projectUserId", "sequenceId")
      VALUES
        (${tenancyId}::uuid, ${teamId}::uuid, ${userId}::uuid, 1),
        (${tenancyId}::uuid, ${teamId}::uuid, ${pendingUserId}::uuid, NULL)`;
    await tx.$executeRaw`
      INSERT INTO "TeamMemberDirectPermission" ("tenancyId", "teamId", "projectUserId", "permissionId", "sequenceId")
      VALUES
        (${tenancyId}::uuid, ${teamId}::uuid, ${userId}::uuid, 'read', 2),
        (${tenancyId}::uuid, ${teamId}::uuid, ${pendingUserId}::uuid, 'read', NULL)`;
    await tx.$executeRaw`
      INSERT INTO "DeletedRow" ("tenancyId", "tableName", "primaryKey", "sequenceId")
      SELECT ${tenancyId}::uuid, kind, jsonb_build_object('teamId', ${teamId}::uuid, 'projectUserId', uid, 'permissionId', perm), seq
      FROM (VALUES
        ('TeamMember', ${userId}::uuid, NULL, 9),
        ('TeamMemberDirectPermission', ${userId}::uuid, 'read', 10),
        ('TeamMember', gen_random_uuid(), NULL, 5),
        ('TeamMemberDirectPermission', ${userId}::uuid, 'write', 6),
        ('TeamMember', ${pendingUserId}::uuid, NULL, 7),
        ('TeamMemberDirectPermission', ${pendingUserId}::uuid, 'read', 8)
      ) AS d(kind, uid, perm, seq)`;

    for (const [mapping, live, deleted, pendingDeletion, checkpoint] of [
      [DEFAULT_DB_SYNC_MAPPINGS.team_member_profiles, 1n, 5n, 7n, 9n],
      [DEFAULT_DB_SYNC_MAPPINGS.team_permissions, 2n, 6n, 8n, 10n],
    ] as const) {
      for (const query of [mapping.internalDbFetchQuery, mapping.internalDbFetchQueries.clickhouse]) {
        const fetch = async (cursor: bigint) => {
          const rows = await tx.$queryRawUnsafe<Record<string, unknown>[]>(query, tenancyId, cursor);
          return rows.map(row => ({
            sequence: row.sequence_id ?? row.sync_sequence_id,
            deleted: "is_deleted" in row ? row.is_deleted : row.sync_is_deleted,
            checkpointOnly: "is_deleted" in row ? row.is_deleted === null : isTeamSyncCheckpoint(mapping.targetTable, row),
          }));
        };
        const tail = { sequence: checkpoint, deleted: null, checkpointOnly: true };
        expect(await fetch(0n)).toEqual([
          { sequence: live, deleted: false, checkpointOnly: false },
          { sequence: deleted, deleted: true, checkpointOnly: false },
          { sequence: pendingDeletion, deleted: true, checkpointOnly: false },
          tail,
        ]);
        // A batch containing only the superseded deletion must still advance the cursor.
        expect(await fetch(8n)).toEqual([tail]);
        expect(await fetch(checkpoint)).toEqual([]);
      }
    }
  });
});
