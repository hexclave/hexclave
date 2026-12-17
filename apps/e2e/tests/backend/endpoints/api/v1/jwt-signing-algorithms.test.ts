import { wait } from "@hexclave/shared/dist/utils/promises";
import * as jose from "jose";
import { it } from "../../../../helpers";
import { Auth, Project, backendContext, niceBackendFetch } from "../../../backend-helpers";
import { withInternalDatabase } from "./external-db-sync-utils";

async function setSigningAlgorithm(algorithm: string) {
  await Project.updateProjectConfig({
    "project.jwtSigningAlgorithm": algorithm,
  });
}

async function getJwks() {
  const projectKeys = backendContext.value.projectKeys;
  if (projectKeys === "no-project") throw new Error("No project selected");
  const response = await niceBackendFetch(`/api/v1/projects/${projectKeys.projectId}/.well-known/jwks.json?include_anonymous=true`);
  if (response.status !== 200) throw new Error(`Unexpected JWKS response status ${response.status}`);
  return response.body as { keys: (jose.JWK & { kid: string, alg: string })[] };
}

async function refreshAccessToken() {
  const refreshToken = backendContext.value.userAuth?.refreshToken;
  const response = await niceBackendFetch("/api/v1/auth/sessions/current/refresh", {
    method: "POST",
    accessType: "client",
    userAuth: { refreshToken },
  });
  if (response.status !== 200) throw new Error(`Unexpected refresh response status ${response.status}`);
  backendContext.set({ userAuth: { accessToken: response.body.access_token, refreshToken } });
  return response.body.access_token as string;
}

async function getSigningStatus() {
  const response = await niceBackendFetch("/api/latest/internal/jwt-signing-algorithms", { accessType: "admin" });
  if (response.status !== 200) throw new Error(`Unexpected signing status response status ${response.status}`);
  return response.body as { signing_algorithm: string, accepted_algorithms: { algorithm: string, accepted_until_millis: number | null }[] };
}

/** Moves the end of the transition period of the project's retired algorithms into the past. */
async function endTransitionPeriod(projectId: string) {
  await withInternalDatabase(async (client) => {
    await client.query(
      `UPDATE "RetiredJwtSigningAlgorithm" SET "acceptedUntil" = NOW() - INTERVAL '1 second' WHERE "keyScope" = $1`,
      [`project:${projectId}`],
    );
  });
  // the backend caches the signing configuration of projects for 30 seconds
  await wait(31_000);
}

async function getCurrentUser(accessToken: string) {
  const refreshToken = backendContext.value.userAuth?.refreshToken;
  return await niceBackendFetch("/api/v1/users/me", {
    accessType: "client",
    userAuth: { accessToken, refreshToken },
  });
}

it("signs access tokens of new projects with ES384", async ({ expect }) => {
  await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  const accessToken = backendContext.value.userAuth!.accessToken!;
  expect(jose.decodeProtectedHeader(accessToken).alg).toBe("ES384");
  const jwks = await getJwks();
  expect(new Set(jwks.keys.map((key) => key.alg))).toEqual(new Set(["ES384"]));
  expect(await getSigningStatus()).toEqual({
    signing_algorithm: "ES384",
    accepted_algorithms: [{ algorithm: "ES384", accepted_until_millis: null }],
  });
  expect((await getCurrentUser(accessToken)).status).toBe(200);
});

for (const [algorithm, expectedKey] of [
  ["ES256", { kty: "EC", crv: "P-256" }],
  ["ES512", { kty: "EC", crv: "P-521" }],
  ["RS256", { kty: "RSA", e: "AQAB" }],
  ["RS384", { kty: "RSA", e: "AQAB" }],
  ["RS512", { kty: "RSA", e: "AQAB" }],
] as const) {
  it(`signs access tokens with ${algorithm} when configured`, { timeout: 120_000 }, async ({ expect }) => {
    const { projectId } = await Project.createAndSwitch();
    await setSigningAlgorithm(algorithm);
    await Auth.Password.signUpWithEmail();
    const accessToken = backendContext.value.userAuth!.accessToken!;

    const header = jose.decodeProtectedHeader(accessToken);
    expect(header.alg).toBe(algorithm);

    // The JWKS publishes the signing algorithm's keys first, followed by the keys of the previous algorithm (which is
    // still accepted for a while)
    const jwks = await getJwks();
    const signingKeys = jwks.keys.filter((key) => key.alg === algorithm);
    // the legacy ES256 derivation has two keys per audience (old and new), the others one
    expect(signingKeys).toHaveLength(algorithm === "ES256" ? 6 : 3);
    for (const key of signingKeys) {
      expect(key).toMatchObject(expectedKey);
      expect(key).not.toHaveProperty("d");
      expect(key).not.toHaveProperty("p");
      if (key.kty === "RSA") {
        expect(Buffer.from(key.n!, "base64url").length * 8).toBe(3072);
      }
    }
    expect(jwks.keys[0].alg).toBe(algorithm);
    expect(new Set(jwks.keys.map((key) => key.alg))).toEqual(new Set([algorithm, "ES384"]));
    expect(signingKeys.map((key) => key.kid)).toContain(header.kid);

    // Third parties can verify the token with the JWKS
    const { payload } = await jose.jwtVerify(accessToken, jose.createLocalJWKSet(jwks), {
      audience: projectId,
      algorithms: [algorithm],
    });
    expect(payload.aud).toBe(projectId);

    // The backend accepts the token
    const meResponse = await getCurrentUser(accessToken);
    expect(meResponse.status).toBe(200);
    expect(meResponse.body.id).toBe(payload.sub);

    // Signing is deterministic per project, so the key stays the same for later tokens
    const refreshedAccessToken = await refreshAccessToken();
    expect(jose.decodeProtectedHeader(refreshedAccessToken)).toEqual(header);
  });
}

it("keeps accepting tokens of the previous algorithm until they have expired", { timeout: 300_000 }, async ({ expect }) => {
  const { projectId } = await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  const es384Token = backendContext.value.userAuth!.accessToken!;
  expect(jose.decodeProtectedHeader(es384Token).alg).toBe("ES384");

  const switchedAt = Date.now();
  await setSigningAlgorithm("RS256");
  const rs256Token = await refreshAccessToken();
  expect(jose.decodeProtectedHeader(rs256Token).alg).toBe("RS256");

  // Both tokens are accepted during the transition period, and verifiable with the JWKS
  expect((await getCurrentUser(es384Token)).status).toBe(200);
  expect((await getCurrentUser(rs256Token)).status).toBe(200);
  const jwks = await getJwks();
  expect(jwks.keys[0].alg).toBe("RS256");
  expect(new Set(jwks.keys.map((key) => key.alg))).toEqual(new Set(["RS256", "ES384"]));
  await jose.jwtVerify(es384Token, jose.createLocalJWKSet(jwks));
  await jose.jwtVerify(rs256Token, jose.createLocalJWKSet(jwks));

  // The transition period lasts for the access token lifetime (but at least 5 minutes) plus a two-minute margin; the
  // lifetime depends on the environment (10 minutes by default)
  const status = await getSigningStatus();
  expect(status.signing_algorithm).toBe("RS256");
  expect(status.accepted_algorithms).toEqual([
    { algorithm: "RS256", accepted_until_millis: null },
    { algorithm: "ES384", accepted_until_millis: expect.any(Number) },
  ]);
  const acceptedFor = status.accepted_algorithms[1].accepted_until_millis! - switchedAt;
  expect(acceptedFor).toBeGreaterThan(6.5 * 60 * 1000);
  expect(acceptedFor).toBeLessThan(13 * 60 * 1000);

  // Once the transition period is over, tokens signed with the previous algorithm are rejected, and its keys are
  // removed from the JWKS
  await endTransitionPeriod(projectId);
  const rejectedResponse = await getCurrentUser(es384Token);
  expect(rejectedResponse.status).toBe(401);
  expect(rejectedResponse.body.code).toBe("UNPARSABLE_ACCESS_TOKEN");
  expect((await getCurrentUser(rs256Token)).status).toBe(200);
  expect(new Set((await getJwks()).keys.map((key) => key.alg))).toEqual(new Set(["RS256"]));
  expect((await getSigningStatus()).accepted_algorithms).toEqual([
    { algorithm: "RS256", accepted_until_millis: null },
  ]);
});

it("accepts an algorithm again immediately after switching back to it", { timeout: 300_000 }, async ({ expect }) => {
  const { projectId } = await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  await setSigningAlgorithm("ES256");
  const es256Token = await refreshAccessToken();
  expect(jose.decodeProtectedHeader(es256Token).alg).toBe("ES256");
  await endTransitionPeriod(projectId);

  // switching back to ES384 retires ES256 and un-retires ES384
  await setSigningAlgorithm("ES384");
  const es384Token = await refreshAccessToken();
  expect(jose.decodeProtectedHeader(es384Token).alg).toBe("ES384");
  expect((await getCurrentUser(es384Token)).status).toBe(200);
  expect((await getCurrentUser(es256Token)).status).toBe(200);
  expect((await getSigningStatus()).accepted_algorithms.map((accepted) => accepted.algorithm)).toEqual(["ES384", "ES256"]);
});

it("rejects tokens that use an algorithm the project has not configured", { timeout: 120_000 }, async ({ expect }) => {
  const { projectId } = await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  const { privateKey } = await jose.generateKeyPair("RS256");
  const forgedToken = await new jose.SignJWT({ sub: "00000000-0000-0000-0000-000000000000", branch_id: "main", is_anonymous: false, is_restricted: false, restricted_reason: null })
    .setProtectedHeader({ alg: "RS256", kid: "forged" })
    .setAudience(projectId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  const response = await getCurrentUser(forgedToken);
  expect(response.status).toBe(401);
  expect(response.body.code).toBe("UNPARSABLE_ACCESS_TOKEN");
});

it("rejects RSA tokens with audiences that don't belong to the project", { timeout: 120_000 }, async ({ expect }) => {
  const { projectId } = await Project.createAndSwitch();
  await setSigningAlgorithm("RS256");
  await Auth.Password.signUpWithEmail();
  const { privateKey } = await jose.generateKeyPair("RS256");
  // Each of these audiences would need its own RSA key if the backend tried to verify them, so they must be rejected
  // before any key is derived
  for (let i = 0; i < 20; i++) {
    const forgedToken = await new jose.SignJWT({ sub: "00000000-0000-0000-0000-000000000000", branch_id: "main", is_anonymous: false, is_restricted: false, restricted_reason: null })
      .setProtectedHeader({ alg: "RS256", kid: "forged" })
      .setAudience(`${projectId}:forged-${i}`)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    const response = await getCurrentUser(forgedToken);
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("UNPARSABLE_ACCESS_TOKEN");
  }
});

it("rejects invalid signing algorithms in the project config", async ({ expect }) => {
  await Project.createAndSwitch();
  const response = await niceBackendFetch(`/api/latest/internal/config/override/project`, {
    accessType: "admin",
    method: "PATCH",
    body: { config_override_string: JSON.stringify({ "project.jwtSigningAlgorithm": "HS256" }) },
  });
  expect(response.status).toBe(400);
});

it("rejects access tokens with a malformed header as unparsable", async ({ expect }) => {
  await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  const validToken = backendContext.value.userAuth!.accessToken!;
  const [, payload, signature] = validToken.split(".");
  const malformedToken = `${Buffer.from("not json").toString("base64url")}.${payload}.${signature}`;
  const response = await getCurrentUser(`ey${malformedToken.slice(2)}`);
  expect(response.status).toBe(401);
  expect(response.body.code).toBe("UNPARSABLE_ACCESS_TOKEN");
});
