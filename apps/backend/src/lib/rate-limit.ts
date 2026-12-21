import { Prisma } from "@/generated/prisma/client";
import { globalPrismaClient } from "@/prisma-client";
import { captureError, HexclaveAssertionError, throwErr } from "@hexclave/shared/dist/utils/errors";

// Keep the original physical table name so existing buckets survive rollout.
export async function consumeRateLimit(options: {
  keyHash: string,
  operation: string,
  windowMs: number,
  limit: number,
  now?: Date,
}): Promise<boolean> {
  const now = options.now ?? new Date();
  const windowStart = new Date(Math.floor(now.getTime() / options.windowMs) * options.windowMs);
  const expiresAt = new Date(windowStart.getTime() + options.windowMs * 2);
  const rows = await globalPrismaClient.$queryRaw<Array<{ attempts: number }>>(Prisma.sql`
    INSERT INTO "TvDisplayPairingRateLimitBucket" (
      "keyHash", "operation", "windowStart", "attempts", "expiresAt"
    ) VALUES (
      ${options.keyHash}, ${options.operation}, ${windowStart}, 1, ${expiresAt}
    )
    ON CONFLICT ("keyHash", "operation", "windowStart")
    DO UPDATE SET "attempts" = "TvDisplayPairingRateLimitBucket"."attempts" + 1
    RETURNING "attempts"
  `);
  const attempts = rows.at(0)?.attempts ?? throwErr("Rate-limit upsert returned no bucket.");
  // Run bounded cleanup only on bucket creation, never for repeated guesses.
  if (attempts !== 1) return attempts <= options.limit;
  try {
    await globalPrismaClient.$executeRaw`
      DELETE FROM "TvDisplayPairingRateLimitBucket"
      WHERE ("keyHash", "operation", "windowStart") IN (
        SELECT "keyHash", "operation", "windowStart"
        FROM "TvDisplayPairingRateLimitBucket"
        WHERE "expiresAt" < ${now}
        ORDER BY "expiresAt"
        LIMIT 100
      )
    `;
  } catch (cause) {
    captureError("rate-limit-cleanup-failed", new HexclaveAssertionError(
      "Opportunistic rate-limit bucket cleanup failed.",
      { cause },
    ));
  }
  return attempts <= options.limit;
}
