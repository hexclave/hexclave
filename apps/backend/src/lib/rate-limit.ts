import { Prisma } from "@/generated/prisma/client";
import { globalPrismaClient, retryTransaction } from "@/prisma-client";
import { captureError, HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";

// Auth uses the existing bucket table at millisecond resolution. Only admitted
// attempts occupy space, and simultaneous admissions share a row.
export async function consumeRateLimit(options: {
  keyHashes: string[],
  operation: string,
  windowMs: number,
  limit: number,
  reserve?: { challengeHash: string, slots: number, attemptsPerChallenge: number },
  now?: Date,
}): Promise<boolean> {
  const { reserve } = options;
  const keys = [...new Set([...options.keyHashes, ...(reserve ? [reserve.challengeHash] : [])])].sort();
  const admitted = await retryTransaction(globalPrismaClient, async tx => {
    // Lock aliases in a consistent order. The next statement must see the
    // previous holder's commit, including when both requests found no rows.
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
    for (const key of keys) {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`auth:${options.operation}:${key}`}, 0))
      `;
    }
    const now = options.now
      ? Prisma.sql`${options.now}::timestamptz AT TIME ZONE 'UTC'`
      : Prisma.sql`statement_timestamp() AT TIME ZONE 'UTC'`;
    // Record challenge usage alongside both aliases under the same locks.
    // Concurrent checks and sign-ins share the same per-challenge allowance.
    const limit = reserve ? Prisma.sql`CASE WHEN EXISTS (
      SELECT 1 FROM "TvDisplayPairingRateLimitBucket"
      WHERE "keyHash" = ${reserve.challengeHash} AND "operation" = ${options.operation} AND "expiresAt" > t
      HAVING SUM("attempts") >= ${reserve.attemptsPerChallenge}::int
    ) THEN ${options.limit - reserve.slots}::int ELSE ${options.limit}::int END` : Prisma.sql`${options.limit}`;
    const written = await tx.$executeRaw`
      WITH stamp AS (SELECT date_trunc('milliseconds', ${now}) AS t),
           subjects AS (SELECT unnest(ARRAY[${Prisma.join(keys)}]::text[]) AS key)
      INSERT INTO "TvDisplayPairingRateLimitBucket" ("keyHash", "operation", "windowStart", "attempts", "expiresAt")
      SELECT key, ${options.operation}, t, 1, t + ${options.windowMs} * interval '1 millisecond'
      FROM subjects CROSS JOIN stamp
      WHERE NOT EXISTS (
        SELECT 1 FROM "TvDisplayPairingRateLimitBucket"
        WHERE "keyHash" IN (SELECT key FROM subjects) AND "operation" = ${options.operation}
          AND "expiresAt" > t
        GROUP BY "keyHash" HAVING SUM("attempts") >= ${limit}
      )
      ON CONFLICT ("keyHash", "operation", "windowStart")
      DO UPDATE SET "attempts" = "TvDisplayPairingRateLimitBucket"."attempts" + 1
    `;
    return written === keys.length;
  });

  // Bound cleanup work and keep it outside the admission transaction.
  if (admitted && Math.random() < 0.05) {
    try {
      await globalPrismaClient.$executeRaw`
        DELETE FROM "TvDisplayPairingRateLimitBucket"
        WHERE ("keyHash", "operation", "windowStart") IN (
          SELECT "keyHash", "operation", "windowStart"
          FROM "TvDisplayPairingRateLimitBucket"
          WHERE "expiresAt" < (statement_timestamp() AT TIME ZONE 'UTC')
          ORDER BY "expiresAt" LIMIT 100 FOR UPDATE SKIP LOCKED
        )
      `;
    } catch (cause) {
      captureError("rate-limit-cleanup-failed", new HexclaveAssertionError("Rate-limit bucket cleanup failed.", { cause }));
    }
  }
  return admitted;
}
