import { Prisma } from "@/generated/prisma/client";
import { PrismaClientTransaction, RawQuery, globalPrismaClient, rawQuery } from "@/prisma-client";
import { getEnvVariable } from "@hexclave/shared/dist/utils/env";
import { HexclaveAssertionError, throwErr } from "@hexclave/shared/dist/utils/errors";
import { isJwtSigningAlgorithm, type JwtSigningAlgorithm } from "@hexclave/shared/dist/utils/jwt-algorithms";
import * as jose from "jose";

// When a key scope (a project's access tokens, or one of the backend's internal token types) switches to a new JWT
// signing algorithm, the previous algorithm is "retired": tokens signed with it are still accepted until the longest-lived
// token issued before the switch has expired, and rejected afterwards. Retired algorithms are stored in the
// `RetiredJwtSigningAlgorithm` table.

export type RetiredJwtSigningAlgorithm = {
  algorithm: JwtSigningAlgorithm,
  acceptedUntil: Date,
};

/**
 * Returns the length of a JWT expiration timespan (eg. "10min" or "1 hour"), as interpreted by `jose`.
 */
export function getJwtTimespanMs(timespan: string): number {
  const epochSeconds = () => Math.floor(Date.now() / 1000);
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = epochSeconds();
    // let jose parse the timespan, so every format it accepts for `setExpirationTime` is supported; it adds the
    // timespan to its own clock reading
    const token = new jose.UnsecuredJWT({}).setExpirationTime(timespan).encode();
    const exp = jose.decodeJwt(token).exp ?? throwErr("JWT has no expiration time", { timespan });
    if (epochSeconds() !== before) {
      // jose's clock reading may have been in either second, so measure again
      continue;
    }
    if (exp <= before) {
      throw new HexclaveAssertionError("JWT expiration timespan must be positive", { timespan });
    }
    return (exp - before) * 1000;
  }
  throw new HexclaveAssertionError("Could not measure the JWT expiration timespan", { timespan });
}

export function getAccessTokenExpirationTime(): string {
  return getEnvVariable("STACK_ACCESS_TOKEN_EXPIRATION_TIME", "10min");
}

/**
 * How long a project keeps accepting access tokens signed with its previous algorithm after switching to a new one.
 *
 * This is the access token lifetime (at least 5 minutes, the lifetime of tokens from external auth sessions), plus a
 * margin for clock skew and requests that are still in flight.
 */
export function getAccessTokenAlgorithmTransitionMs(): number {
  return Math.max(getJwtTimespanMs(getAccessTokenExpirationTime()), 5 * 60 * 1000) + 2 * 60 * 1000;
}

/** A SQL expression for the given time as a UTC `TIMESTAMP` (without time zone), independent of the session time zone. */
function utcTimestampSql(millisSinceEpoch: number) {
  return Prisma.sql`(to_timestamp(${String(millisSinceEpoch)}::numeric / 1000) AT TIME ZONE 'UTC')`;
}

export function getProjectJwtKeyScope(projectId: string) {
  return `project:${projectId}`;
}

export function getRetiredJwtSigningAlgorithmsQuery(keyScope: string): RawQuery<RetiredJwtSigningAlgorithm[]> {
  return {
    supportedPrismaClients: ["global"],
    // Read from the primary, so a switch is visible immediately after it was made
    readOnlyQuery: false,
    // `acceptedUntil` is a UTC timestamp without time zone; read it as milliseconds since the epoch, so it doesn't depend
    // on how timestamps are serialized or which time zone the server is in
    sql: Prisma.sql`
      SELECT "algorithm", (EXTRACT(EPOCH FROM "acceptedUntil") * 1000)::float8 AS "acceptedUntilMillis"
      FROM "RetiredJwtSigningAlgorithm"
      WHERE "keyScope" = ${keyScope}
    `,
    postProcess: (rows: { algorithm: string, acceptedUntilMillis: number | string }[]) => rows.flatMap((row) => isJwtSigningAlgorithm(row.algorithm)
      ? [{ algorithm: row.algorithm, acceptedUntil: new Date(Number(row.acceptedUntilMillis)) }]
      : []),
  };
}

/**
 * Returns the algorithms that are accepted at the given time, with the current signing algorithm first.
 */
export function getAcceptedJwtSigningAlgorithms(options: {
  signingAlgorithm: JwtSigningAlgorithm,
  retiredAlgorithms: RetiredJwtSigningAlgorithm[],
  now: Date,
}): { algorithm: JwtSigningAlgorithm, acceptedUntil: Date | null }[] {
  return [
    { algorithm: options.signingAlgorithm, acceptedUntil: null },
    ...options.retiredAlgorithms
      .filter((retired) => retired.algorithm !== options.signingAlgorithm && retired.acceptedUntil > options.now)
      .sort((a, b) => b.acceptedUntil.getTime() - a.acceptedUntil.getTime()),
  ];
}

/**
 * Records that a key scope switched from one signing algorithm to another (if it did). Tokens signed with the old
 * algorithm stay accepted for `getTransitionMs()`; the new algorithm is no longer retired (if it was before).
 */
export async function recordJwtSigningAlgorithmSwitch(tx: PrismaClientTransaction, options: {
  keyScope: string,
  oldAlgorithm: JwtSigningAlgorithm,
  newAlgorithm: JwtSigningAlgorithm,
  getTransitionMs: () => number,
}) {
  if (options.oldAlgorithm === options.newAlgorithm) return;
  const acceptedUntil = utcTimestampSql(Date.now() + options.getTransitionMs());
  await tx.$executeRaw`
    INSERT INTO "RetiredJwtSigningAlgorithm" ("keyScope", "algorithm", "acceptedUntil", "createdAt", "updatedAt")
    VALUES (${options.keyScope}, ${options.oldAlgorithm}, ${acceptedUntil}, NOW(), NOW())
    ON CONFLICT ("keyScope", "algorithm") DO UPDATE
    SET "acceptedUntil" = GREATEST("RetiredJwtSigningAlgorithm"."acceptedUntil", EXCLUDED."acceptedUntil"),
        "updatedAt" = NOW()
  `;
  await tx.$executeRaw`
    DELETE FROM "RetiredJwtSigningAlgorithm"
    WHERE "keyScope" = ${options.keyScope} AND "algorithm" = ${options.newAlgorithm}
  `;
}

/**
 * The algorithm internal tokens (tokens that the backend signs and verifies itself, like workflow run tokens) are signed
 * with. Before, they were signed with `legacyInternalJwtSigningAlgorithm`.
 */
export const internalJwtSigningAlgorithm = "ES384" satisfies JwtSigningAlgorithm;
const legacyInternalJwtSigningAlgorithm = "ES256" satisfies JwtSigningAlgorithm;

const internalTokenLegacyAcceptedUntil = new Map<string, Promise<Date>>();

// During a rolling deploy, instances running the previous version keep signing legacy tokens after an instance running
// this version has started the transition. This margin covers the time until they're all replaced.
const internalTokenDeployMarginMs = 30 * 60 * 1000;

/**
 * Returns the algorithms that verifiers of an internal token type should currently accept.
 *
 * Tokens signed with the legacy algorithm (by backend versions from before the switch) are accepted until
 * `maxTokenLifetimeMs` plus a deploy margin after this backend version first verified a token of this type. Legacy
 * tokens are only signed until the deploy has finished, so all of them have expired by then; afterwards, only
 * `internalJwtSigningAlgorithm` is accepted. (If a deploy takes longer than the margin, tokens that old instances sign
 * near its end can be rejected before they expire.) Signing doesn't need this lookup, so it can't fail because of it.
 */
export async function getAcceptedInternalTokenAlgorithms(options: {
  tokenType: string,
  maxTokenLifetimeMs: number,
}): Promise<JwtSigningAlgorithm[]> {
  const keyScope = `internal:${options.tokenType}`;
  let acceptedUntilPromise = internalTokenLegacyAcceptedUntil.get(keyScope);
  if (!acceptedUntilPromise) {
    acceptedUntilPromise = (async () => {
      // The first backend instance to get here starts the transition. The row is never updated afterwards, so it's
      // safe to cache it for the lifetime of the process.
      const acceptedUntil = utcTimestampSql(Date.now() + options.maxTokenLifetimeMs + internalTokenDeployMarginMs);
      await globalPrismaClient.$executeRaw`
        INSERT INTO "RetiredJwtSigningAlgorithm" ("keyScope", "algorithm", "acceptedUntil", "createdAt", "updatedAt")
        VALUES (${keyScope}, ${legacyInternalJwtSigningAlgorithm}, ${acceptedUntil}, NOW(), NOW())
        ON CONFLICT ("keyScope", "algorithm") DO NOTHING
      `;
      const retired = await rawQuery(globalPrismaClient, getRetiredJwtSigningAlgorithmsQuery(keyScope));
      const row = retired.find((row) => row.algorithm === legacyInternalJwtSigningAlgorithm);
      if (!row) {
        throw new HexclaveAssertionError("Retired internal token algorithm was not found after inserting it", { keyScope });
      }
      return row.acceptedUntil;
    })();
    acceptedUntilPromise.catch(() => internalTokenLegacyAcceptedUntil.delete(keyScope));
    internalTokenLegacyAcceptedUntil.set(keyScope, acceptedUntilPromise);
  }
  const legacyAcceptedUntil = await acceptedUntilPromise;
  return legacyAcceptedUntil > new Date()
    ? [internalJwtSigningAlgorithm, legacyInternalJwtSigningAlgorithm]
    : [internalJwtSigningAlgorithm];
}

import.meta.vitest?.describe("JWT signing algorithm transitions", () => {
  const { test, expect } = import.meta.vitest!;

  test("getJwtTimespanMs", () => {
    expect(getJwtTimespanMs("10min")).toBe(10 * 60 * 1000);
    expect(getJwtTimespanMs("30s")).toBe(30 * 1000);
    expect(getJwtTimespanMs("1 hour")).toBe(60 * 60 * 1000);
    expect(getJwtTimespanMs("+2 days")).toBe(2 * 24 * 60 * 60 * 1000);
    expect(getJwtTimespanMs("1.5h from now")).toBe(90 * 60 * 1000);
    expect(() => getJwtTimespanMs("10 lightyears")).toThrow();
    expect(() => getJwtTimespanMs("0s")).toThrow();
    expect(() => getJwtTimespanMs("10min ago")).toThrow();
  });

  test("getJwtTimespanMs measures again if the clock crosses a second boundary", () => {
    const { vi } = import.meta.vitest!;
    vi.useFakeTimers();
    try {
      // jose reads the (fake) clock with `new Date()`, which is already in the next second
      vi.setSystemTime(1_001_000);
      // our first reading is still in the previous second, so the first measurement is discarded
      const dateNow = vi.spyOn(Date, "now").mockReturnValueOnce(1_000_999);
      expect(getJwtTimespanMs("10min")).toBe(10 * 60 * 1000);
      expect(getJwtTimespanMs("1s")).toBe(1000);
      expect(() => getJwtTimespanMs("0s")).toThrow();
      expect(dateNow).toHaveBeenCalledTimes(2 + 2 + 2 + 2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  test("getAcceptedJwtSigningAlgorithms", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const minutesFromNow = (minutes: number) => new Date(now.getTime() + minutes * 60 * 1000);
    expect(getAcceptedJwtSigningAlgorithms({ signingAlgorithm: "ES384", retiredAlgorithms: [], now })).toEqual([
      { algorithm: "ES384", acceptedUntil: null },
    ]);
    expect(getAcceptedJwtSigningAlgorithms({
      signingAlgorithm: "ES384",
      retiredAlgorithms: [
        { algorithm: "ES256", acceptedUntil: minutesFromNow(5) },
        { algorithm: "RS256", acceptedUntil: minutesFromNow(-1) },
        { algorithm: "ES512", acceptedUntil: minutesFromNow(10) },
        // the current algorithm is never listed as retired
        { algorithm: "ES384", acceptedUntil: minutesFromNow(10) },
      ],
      now,
    })).toEqual([
      { algorithm: "ES384", acceptedUntil: null },
      { algorithm: "ES512", acceptedUntil: minutesFromNow(10) },
      { algorithm: "ES256", acceptedUntil: minutesFromNow(5) },
    ]);
  });
});
