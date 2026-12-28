import { consumeRateLimit } from "@/lib/rate-limit";
import { KnownErrors } from "@hexclave/shared";
import { getEnvVariable } from "@hexclave/shared/dist/utils/env";
import { createHmac } from "node:crypto";

const limits = {
  "otp-send": 5,
  "reset-send": 5,
  "otp-verify": 20,
  "totp-verify": 10,
  password: 20,
  "password-update": 20,
};

// Charge before checking a secret, outside any transaction that may roll back.
// A successful first factor must never reset the second factor's budget.
export async function limitAuthAttempts(
  tenancyId: string,
  ...[operation, subject]:
    | ["otp-verify", { email: string, userId?: string, codeId: string, isPreflight?: boolean }]
    | [Exclude<keyof typeof limits, "otp-verify">, { userId: string } | { email: string, userId?: string }]
) {
  // The address stays stable through signup. Once known, also count the
  // account so switching between its email addresses cannot reset the limit.
  const keyHashes: string[] = [];
  if ("email" in subject) {
    keyHashes.push(hashKey("email", subject.email.trim().toLowerCase()));
  }
  if (subject.userId !== undefined) {
    keyHashes.push(hashKey("user", subject.userId));
  }

  // Only codes with fewer than three attempts can use the final five shared slots.
  // A preflight must leave room for redemption under both limits. Evaluate
  // admission as if the check had already spent one attempt, but charge only one.
  const headroom = operation === "otp-verify" && subject.isPreflight ? 1 : 0;
  const reserve = operation === "otp-verify"
    ? { challengeHash: hashKey("challenge", subject.codeId), slots: 5, attemptsPerChallenge: 3 - headroom }
    : undefined;
  if (!await consumeRateLimit({ keyHashes, operation, windowMs: 10 * 60_000, limit: limits[operation] - headroom, reserve })) {
    throw new KnownErrors.AuthRateLimitExceeded();
  }

  function hashKey(kind: "user" | "email" | "challenge", value: string) {
    return createHmac("sha256", getEnvVariable("STACK_SERVER_SECRET"))
      .update(JSON.stringify(["auth", tenancyId, kind, value]))
      .digest("hex");
  }
}
