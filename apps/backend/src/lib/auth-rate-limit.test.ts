import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { limitAuthAttempts } from "./auth-rate-limit";
import { consumeRateLimit } from "./rate-limit";

it("admits only the allowed concurrent attempts and reopens in the next window", async () => {
  const options = {
    keyHash: randomUUID(), operation: "test", limit: 5, windowMs: 60_000,
    now: new Date(Math.floor(Date.now() / 60_000) * 60_000),
  };
  const results = await Promise.all(Array.from({ length: 15 }, () => consumeRateLimit(options)));
  expect(results.filter(Boolean)).toHaveLength(5);
  expect(await consumeRateLimit({ ...options, now: new Date(+options.now + 60_000) })).toBe(true);
});

it("groups email case variants but isolates tenants, users and operations", async () => {
  const tenant = randomUUID();
  const email = `${randomUUID()}@example.com`;
  const send = () => limitAuthAttempts(tenant, "otp-send", { email });
  await Promise.all(Array.from({ length: 5 }, send));
  await expect(limitAuthAttempts(tenant, "otp-send", { email: email.toUpperCase() })).rejects.toMatchObject({
    statusCode: 429, errorCode: "AUTH_RATE_LIMIT_EXCEEDED",
  });
  await limitAuthAttempts(randomUUID(), "otp-send", { email });
  await limitAuthAttempts(tenant, "otp-send", { email: "another@example.com" });
  await limitAuthAttempts(tenant, "otp-verify", { email });
});
