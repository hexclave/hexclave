import { Prisma } from "@/generated/prisma/client";
import { PrismaClientTransaction, RawQuery, globalPrismaClient, rawQuery } from "@/prisma-client";
import { getEnvVariable } from "@hexclave/shared/dist/utils/env";
import { HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";
import { isJwtSigningAlgorithm, type JwtSigningAlgorithm } from "@hexclave/shared/dist/utils/jwt-algorithms";

// When a key scope (a project's access tokens, or one of the backend's internal token types) switches to a new JWT
// signing algorithm, the previous algorithm is "retired": tokens signed with it are still accepted until the longest-lived
// token issued before the switch has expired, and rejected afterwards. Retired algorithms are stored in the
// `RetiredJwtSigningAlgorithm` table.

export type RetiredJwtSigningAlgorithm = {
  algorithm: JwtSigningAlgorithm,
  acceptedUntil: Date,
};

const timespanUnitsInSeconds: [RegExp, number][] = [
  [/^(seconds?|secs?|s)$/, 1],
  [/^(minutes?|mins?|m)$/, 60],
  [/^(hours?|hrs?|h)$/, 60 * 60],
  [/^(days?|d)$/, 24 * 60 * 60],
  [/^(weeks?|w)$/, 7 * 24 * 60 * 60],
  [/^(years?|yrs?|y)$/, 365.25 * 24 * 60 * 60],
];

/**
 * Parses a positive timespan in the format that `jose` accepts for JWT expiration times (eg. "10min" or "1 hour").
 */
export function parseJwtTimespanMs(timespan: string): number {
  const match = /^(\d+|\d+\.\d+) ?([a-z]+)$/i.exec(timespan.trim());
  const unit = match && timespanUnitsInSeconds.find(([regex]) => regex.test(match[2].toLowerCase()));
  if (!match || !unit) {
    throw new HexclaveAssertionError("Invalid JWT timespan", { timespan });
  }
  return Math.round(Number(match[1]) * unit[1] * 1000);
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
  return Math.max(parseJwtTimespanMs(getAccessTokenExpirationTime()), 5 * 60 * 1000) + 2 * 60 * 1000;
}

export function getProjectJwtKeyScope(projectId: string) {
  return `project:${projectId}`;
}

export function getRetiredJwtSigningAlgorithmsQuery(keyScope: string): RawQuery<RetiredJwtSigningAlgorithm[]> {
  return {
    supportedPrismaClients: ["global"],
    // Read from the primary, so a switch is visible immediately after it was made
    readOnlyQuery: false,
    sql: Prisma.sql`
      SELECT "algorithm", "acceptedUntil"
      FROM "RetiredJwtSigningAlgorithm"
      WHERE "keyScope" = ${keyScope}
    `,
    postProcess: (rows: { algorithm: string, acceptedUntil: Date | string }[]) => rows.flatMap((row) => isJwtSigningAlgorithm(row.algorithm)
      ? [{ algorithm: row.algorithm, acceptedUntil: new Date(row.acceptedUntil) }]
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
 * Records that a key scope switched from one signing algorithm to another. Tokens signed with the old algorithm stay
 * accepted for `transitionMs`; the new algorithm is no longer retired (if it was before).
 */
export async function recordJwtSigningAlgorithmSwitch(tx: PrismaClientTransaction, options: {
  keyScope: string,
  oldAlgorithm: JwtSigningAlgorithm,
  newAlgorithm: JwtSigningAlgorithm,
  transitionMs: number,
}) {
  if (options.oldAlgorithm === options.newAlgorithm) return;
  const acceptedUntil = new Date(Date.now() + options.transitionMs);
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

/**
 * Returns the algorithms that verifiers of an internal token type should currently accept.
 *
 * Tokens signed with the legacy algorithm (by backend versions from before the switch) are accepted until
 * `maxTokenLifetimeMs` after this backend version first signed or verified a token of this type, ie. after it was
 * deployed; afterwards, only `internalJwtSigningAlgorithm` is accepted.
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
      const acceptedUntil = new Date(Date.now() + options.maxTokenLifetimeMs + 2 * 60 * 1000);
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

  test("parseJwtTimespanMs", () => {
    expect(parseJwtTimespanMs("10min")).toBe(10 * 60 * 1000);
    expect(parseJwtTimespanMs("30s")).toBe(30 * 1000);
    expect(parseJwtTimespanMs("1 hour")).toBe(60 * 60 * 1000);
    expect(parseJwtTimespanMs("1.5h")).toBe(90 * 60 * 1000);
    expect(parseJwtTimespanMs("2 days")).toBe(2 * 24 * 60 * 60 * 1000);
    expect(() => parseJwtTimespanMs("-10min")).toThrow();
    expect(() => parseJwtTimespanMs("10 lightyears")).toThrow();
    expect(() => parseJwtTimespanMs("")).toThrow();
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
