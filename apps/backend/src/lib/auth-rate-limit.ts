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
};

// Charge before checking a secret, outside any transaction that may roll back.
// A successful first factor must never reset the second factor's budget.
export async function limitAuthAttempts(
  tenancyId: string,
  operation: keyof typeof limits,
  subject: { userId: string } | { email: string },
) {
  const identity = "userId" in subject ? ["user", subject.userId] : ["email", subject.email.trim().toLowerCase()];
  const keyHash = createHmac("sha256", getEnvVariable("STACK_SERVER_SECRET"))
    .update(JSON.stringify(["auth", tenancyId, ...identity]))
    .digest("hex");
  if (!await consumeRateLimit({ keyHash, operation, windowMs: 10 * 60_000, limit: limits[operation] })) {
    throw new KnownErrors.AuthRateLimitExceeded();
  }
}
