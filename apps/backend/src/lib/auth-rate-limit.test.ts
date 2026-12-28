import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { limitAuthAttempts } from "./auth-rate-limit";
import { consumeRateLimit } from "./rate-limit";

it("counts concurrent attempts across clock boundaries until they age out", async () => {
  const options = {
    keyHashes: [randomUUID()], operation: "test", limit: 5, windowMs: 60_000,
    now: new Date(Math.floor(Date.now() / 60_000) * 60_000 + 59_999),
  };
  const results = await Promise.all(Array.from({ length: 15 }, () => consumeRateLimit(options)));
  expect(results.filter(Boolean)).toHaveLength(5);
  expect(await consumeRateLimit({ ...options, now: new Date(+options.now + 1) })).toBe(false);
  expect(await consumeRateLimit({ ...options, now: new Date(+options.now + 59_999) })).toBe(false);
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
  await limitAuthAttempts(tenant, "otp-verify", { email, codeId: randomUUID() });
});

it("keeps the email budget through signup and shares the user budget across addresses", async () => {
  const tenant = randomUUID();
  const userId = randomUUID();
  const email = "signup@example.com";
  const limited = { statusCode: 429, errorCode: "AUTH_RATE_LIMIT_EXCEEDED" };
  await limitAuthAttempts(tenant, "otp-send", { email });
  for (let i = 0; i < 4; i++) {
    await limitAuthAttempts(tenant, "otp-send", { email, userId });
  }
  await expect(limitAuthAttempts(tenant, "otp-send", { email, userId })).rejects.toMatchObject(limited);
  await limitAuthAttempts(tenant, "otp-send", { email: "second@example.com", userId });
  await expect(limitAuthAttempts(tenant, "otp-send", { email: "third@example.com", userId })).rejects.toMatchObject(limited);
  await limitAuthAttempts(tenant, "otp-send", { userId: randomUUID() });
  await limitAuthAttempts(randomUUID(), "otp-send", { userId });
});

it("releases only the attempts that have aged out and charges aliases together", async () => {
  const email = randomUUID();
  const user = randomUUID();
  const start = Date.now();
  const attempt = (offset: number, ...keyHashes: string[]) => consumeRateLimit({
    keyHashes, operation: "test", limit: 2, windowMs: 60_000, now: new Date(start + offset),
  });
  expect(await attempt(0, user)).toBe(true);
  expect(await attempt(30_000, user)).toBe(true);
  expect(await attempt(31_000, email, user)).toBe(false);
  expect(await attempt(60_000, email, user)).toBe(true);
  expect(await attempt(60_001, user)).toBe(false);
  expect(await attempt(60_001, email)).toBe(true);
});

it("limits password changes independently of public sign-in", async () => {
  const tenant = randomUUID();
  const subject = { userId: randomUUID() };
  for (let i = 0; i < 20; i++) {
    await limitAuthAttempts(tenant, "password-update", subject);
  }
  await expect(limitAuthAttempts(tenant, "password-update", subject)).rejects.toMatchObject({ statusCode: 429 });
  await limitAuthAttempts(tenant, "password", subject);
});

it("allows bounded OTP retries in the reserve without exceeding the shared limit", async () => {
  const tenant = randomUUID();
  const userId = randomUUID();
  const attempt = (codeId: string, email = "first@example.com") =>
    limitAuthAttempts(tenant, "otp-verify", { email, userId, codeId });
  for (let i = 0; i < 15; i++) await attempt(i % 2 ? "a" : "b");
  await expect(attempt("a")).rejects.toMatchObject({ statusCode: 429 });
  const concurrent = await Promise.allSettled(Array.from({ length: 5 }, () => attempt("c", "second@example.com")));
  expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(3);
  for (const result of concurrent) {
    if (result.status === "rejected") expect(result.reason).toMatchObject({ statusCode: 429 });
  }
  const check = () => limitAuthAttempts(tenant, "otp-verify", { email: "first@example.com", userId, codeId: "d", isPreflight: true });
  await check();
  await expect(check()).rejects.toMatchObject({ statusCode: 429 });
  await attempt("d");
  await expect(attempt("d")).rejects.toMatchObject({ statusCode: 429 });
  await expect(attempt("h")).rejects.toMatchObject({ statusCode: 429 });
});
