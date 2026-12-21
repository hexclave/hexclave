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
  subject: { userId: string } | { email: string, userId?: string },
) {
  // The address stays stable through signup. Once known, also count the
  // account so switching between its email addresses cannot reset the limit.
  if ("email" in subject) {
    await charge("email", subject.email.trim().toLowerCase());
  }
  if (subject.userId !== undefined) {
    await charge("user", subject.userId);
  }

  async function charge(kind: "user" | "email", value: string) {
    const keyHash = createHmac("sha256", getEnvVariable("STACK_SERVER_SECRET"))
      .update(JSON.stringify(["auth", tenancyId, kind, value]))
      .digest("hex");
    if (!await consumeRateLimit({ keyHash, operation, windowMs: 10 * 60_000, limit: limits[operation] })) {
      throw new KnownErrors.AuthRateLimitExceeded();
    }
  }
}
