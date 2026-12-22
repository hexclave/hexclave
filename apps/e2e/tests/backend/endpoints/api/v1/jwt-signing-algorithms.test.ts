import { wait } from "@hexclave/shared/dist/utils/promises";
import * as jose from "jose";
import { it } from "../../../../helpers";
import { Auth, Project, backendContext, niceBackendFetch } from "../../../backend-helpers";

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

async function getCurrentUser(accessToken: string) {
  const refreshToken = backendContext.value.userAuth?.refreshToken;
  return await niceBackendFetch("/api/v1/users/me", {
    accessType: "client",
    userAuth: { accessToken, refreshToken },
  });
}

it("signs new projects' access tokens with ES384 by default", async ({ expect }) => {
  const { projectId } = await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  const accessToken = backendContext.value.userAuth!.accessToken!;
  const jwks = await getJwks();
  expect(jwks.keys[0]).toMatchObject({ alg: "ES384", crv: "P-384" });
  await jose.jwtVerify(accessToken, jose.createLocalJWKSet(jwks), { audience: projectId, algorithms: ["ES384"] });
  expect((await getCurrentUser(accessToken)).status).toBe(200);
  expect(jose.decodeProtectedHeader(await refreshAccessToken()).alg).toBe("ES384");
});

for (const [algorithm, expectedKey] of [
  ["ES256", { kty: "EC", crv: "P-256" }],
  ["ES384", { kty: "EC", crv: "P-384" }],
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

    // The JWKS publishes the configured algorithm's keys first, followed by the keys of all EC algorithms
    const jwks = await getJwks();
    const signingKeys = jwks.keys.filter((key) => key.alg === algorithm);
    // ES256 publishes both the legacy and current key for each of the three audiences.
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
    expect(new Set(jwks.keys.map((key) => key.alg))).toEqual(new Set([algorithm, "ES256", "ES384", "ES512"]));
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

it("keeps EC tokens valid after switching algorithms", async ({ expect }) => {
  await Project.createAndSwitch();
  await Auth.Password.signUpWithEmail();
  const es384Token = backendContext.value.userAuth!.accessToken!;
  expect(jose.decodeProtectedHeader(es384Token).alg).toBe("ES384");

  await setSigningAlgorithm("ES256");
  expect((await getCurrentUser(es384Token)).status).toBe(200);
  const es256Token = await refreshAccessToken();
  expect(jose.decodeProtectedHeader(es256Token).alg).toBe("ES256");
  expect((await getCurrentUser(es256Token)).status).toBe(200);

  await setSigningAlgorithm("ES512");
  expect((await getCurrentUser(es256Token)).status).toBe(200);

  // Third parties can still verify the tokens issued before the switches with the current JWKS
  const jwks = jose.createLocalJWKSet(await getJwks());
  await jose.jwtVerify(es384Token, jwks);
  await jose.jwtVerify(es256Token, jwks);
});

it("keeps publishing the keys of all EC algorithms after switching back to ES256", async ({ expect }) => {
  await Project.createAndSwitch();
  await setSigningAlgorithm("ES512");
  await Auth.Password.signUpWithEmail();
  const es512Token = backendContext.value.userAuth!.accessToken!;
  await setSigningAlgorithm("ES256");

  const jwks = await getJwks();
  expect(jwks.keys[0].alg).toBe("ES256");
  expect(new Set(jwks.keys.map((key) => key.alg))).toEqual(new Set(["ES256", "ES384", "ES512"]));
  const { payload } = await jose.jwtVerify(es512Token, jose.createLocalJWKSet(jwks));
  expect(payload.sub).toEqual(expect.any(String));
});

it("only accepts RSA tokens while the project is configured with that algorithm", { timeout: 120_000 }, async ({ expect }) => {
  await Project.createAndSwitch();
  await setSigningAlgorithm("RS256");
  await Auth.Password.signUpWithEmail();
  const rs256Token = backendContext.value.userAuth!.accessToken!;
  expect(jose.decodeProtectedHeader(rs256Token).alg).toBe("RS256");
  expect((await getCurrentUser(rs256Token)).status).toBe(200);

  await setSigningAlgorithm("ES256");
  // the backend caches which algorithms a project accepts for 30 seconds
  await wait(31_000);
  const rejectedResponse = await getCurrentUser(rs256Token);
  expect(rejectedResponse.status).toBe(401);
  expect(rejectedResponse.body.code).toBe("UNPARSABLE_ACCESS_TOKEN");

  // The client recovers by refreshing its access token
  const es256Token = await refreshAccessToken();
  expect(jose.decodeProtectedHeader(es256Token).alg).toBe("ES256");
  expect((await getCurrentUser(es256Token)).status).toBe(200);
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
