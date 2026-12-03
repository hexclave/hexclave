import crypto from "crypto";
import elliptic from "elliptic";
import * as jose from "jose";
import { JOSEAlgNotAllowed, JOSEError, JWSInvalid } from "jose/errors";
import { encodeBase64Url } from "./bytes";
import { getEnvVariable } from "./env";
import { HexclaveAssertionError, errorToNiceString } from "./errors";
import { globalVar } from "./globals";
import { defaultJwtSigningAlgorithm, isJwtSigningAlgorithm, isRsaJwtSigningAlgorithm, type JwtSigningAlgorithm } from "./jwt-algorithms";
import { deriveEcPrivateJwk, deriveRsaPrivateJwk, type EcPrivateJwk, type RsaPrivateJwk } from "./jwt-key-derivation";
import { pick } from "./objects";
import { Result } from "./results";
import { nicify } from "./strings";

function getHexclaveServerSecret() {
  const STACK_SERVER_SECRET = getEnvVariable("STACK_SERVER_SECRET");
  try {
    jose.base64url.decode(STACK_SERVER_SECRET);
  } catch (e) {
    throw new HexclaveAssertionError("STACK_SERVER_SECRET is not valid. Please use the generateKeys script to generate a new secret.", { cause: e });
  }
  return STACK_SERVER_SECRET;
}

export async function getJwtInfo(options: {
  jwt: string,
}) {
  try {
    if (typeof options.jwt !== "string") return Result.error({ error: "JWT input is not a string!", stringifiedInput: nicify(options.jwt) });
    if (!options.jwt.startsWith("ey")) return Result.error({ error: "Input is a string, but not a JWT!", input: options.jwt });
    const decodedJwt = jose.decodeJwt(options.jwt);
    return Result.ok({ payload: decodedJwt });
  } catch (e) {
    return Result.error({
      exception: errorToNiceString(e),
    });
  }
}

export async function signJWT(options: {
  issuer: string,
  audience: string,
  payload: any,
  expirationTime?: string | Date,
  algorithm?: JwtSigningAlgorithm,
}) {
  const privateJwks = await getPrivateJwks({ audience: options.audience, algorithm: options.algorithm });
  const signingJwk = privateJwks[0];
  const privateKey = await jose.importJWK(signingJwk, signingJwk.alg);
  const expirationTime = options.expirationTime instanceof Date
    ? Math.floor(options.expirationTime.getTime() / 1000)
    : options.expirationTime;

  return await new jose.SignJWT(options.payload)
    .setProtectedHeader({ alg: signingJwk.alg, kid: signingJwk.kid })
    .setIssuer(options.issuer)
    .setIssuedAt()
    .setAudience(options.audience)
    .setExpirationTime(expirationTime ?? "5m")
    .sign(privateKey);
}

/**
 * Returns the `alg` header of a JWT without verifying it. Throws a `JOSEError` (rather than the `TypeError` that
 * `jose.decodeProtectedHeader` throws) if the header can't be parsed, so callers can treat it like any other invalid
 * token.
 */
export function decodeJwtAlgorithm(jwt: string): unknown {
  try {
    return jose.decodeProtectedHeader(jwt).alg;
  } catch (e) {
    throw new JWSInvalid("Invalid JWT header", { cause: e });
  }
}

/**
 * Verifies a JWT signed by `signJWT`.
 *
 * `allowedAlgorithms` defaults to ES256. Keys for other algorithms are more expensive to derive, so callers should only
 * allow them once they know that the token's audience actually uses them.
 */
export async function verifyJWT(options: {
  allowedIssuers: string[],
  jwt: string,
  allowedAlgorithms?: readonly JwtSigningAlgorithm[],
}) {
  const decodedJwt = jose.decodeJwt(options.jwt);
  const audience = decodedJwt.aud;
  if (!audience || typeof audience !== "string") {
    throw new JOSEError("Invalid JWT audience");
  }

  const alg = decodeJwtAlgorithm(options.jwt);
  const allowedAlgorithms = options.allowedAlgorithms ?? ["ES256"];
  if (!isJwtSigningAlgorithm(alg) || !allowedAlgorithms.includes(alg)) {
    // `alg` is untrusted and may not even be a string, so it is deliberately not part of the message
    throw new JOSEAlgNotAllowed("JWT algorithm is not allowed");
  }

  const jwkSet = jose.createLocalJWKSet(await getPublicJwkSet(await getPrivateJwks({ audience, algorithm: alg })));
  const verified = await jose.jwtVerify(options.jwt, jwkSet, { issuer: options.allowedIssuers, algorithms: [alg] });
  return verified.payload;
}

export type { EcPrivateJwk, RsaPrivateJwk };
export type PrivateJwk = EcPrivateJwk | RsaPrivateJwk;
async function getPrivateJwkFromDerivedSecret(derivedSecret: string, kid: string): Promise<PrivateJwk> {
  const secretHash = await globalVar.crypto.subtle.digest("SHA-256", jose.base64url.decode(derivedSecret));
  const priv = new Uint8Array(secretHash);

  const ec = new elliptic.ec('p256');
  const key = ec.keyFromPrivate(priv);
  const publicKey = key.getPublic();

  return {
    kty: 'EC',
    crv: 'P-256',
    alg: 'ES256',
    kid: kid,
    d: encodeBase64Url(priv),
    // coordinates must be zero-padded to the full field size (RFC 7518, section 6.2.1.2); some libraries reject
    // shorter values
    x: encodeBase64Url(publicKey.getX().toArrayLike(Buffer, "be", 32)),
    y: encodeBase64Url(publicKey.getY().toArrayLike(Buffer, "be", 32)),
  };
}

const rsaPrivateJwkCache = new Map<string, Promise<RsaPrivateJwk>>();
const maxRsaPrivateJwkCacheSize = 1000;

/**
 * Returns a list of valid private JWKs for the given audience and algorithm (ES256 by default), with the first one
 * taking precedence when signing new JWTs.
 */
export async function getPrivateJwks(options: {
  audience: string,
  algorithm?: JwtSigningAlgorithm,
}): Promise<PrivateJwk[]> {
  const getHashOfJwkInfo = (type: string) => jose.base64url.encode(
    crypto
      .createHash('sha256')
      .update(JSON.stringify([type, getHexclaveServerSecret(), {
        audience: options.audience,
      }]))
      .digest()
  );
  // NOTE (Hexclave rebrand): do NOT rename these "stack-*" literals. They are hashed into the
  // per-audience JWT signing secret and key id (kid); renaming them would rotate every project's
  // JWKS and invalidate all already-issued access tokens. Internal constants, never user-visible.
  const algorithm = options.algorithm ?? defaultJwtSigningAlgorithm;
  if (algorithm !== "ES256") {
    // Keys for the other algorithms are derived from separate, algorithm-specific secrets so that no two algorithms
    // ever share key material.
    const seed = jose.base64url.decode(getHashOfJwkInfo(`hexclave-jwk-audience-secret:${algorithm}`));
    const kid = getHashOfJwkInfo(`hexclave-jwk-kid:${algorithm}`).slice(0, 12);
    if (algorithm === "ES384" || algorithm === "ES512") {
      return [deriveEcPrivateJwk({ seed, algorithm, kid })];
    }
    if (!isRsaJwtSigningAlgorithm(algorithm)) {
      throw new HexclaveAssertionError("Unsupported JWT signing algorithm", { algorithm });
    }
    const cacheKey = `${algorithm}:${kid}:${jose.base64url.encode(seed)}`;
    let cached = rsaPrivateJwkCache.get(cacheKey);
    if (cached) {
      // move the entry to the end, so the least recently used key is evicted first
      rsaPrivateJwkCache.delete(cacheKey);
      rsaPrivateJwkCache.set(cacheKey, cached);
    } else {
      cached = deriveRsaPrivateJwk({ seed, algorithm, kid });
      cached.catch(() => rsaPrivateJwkCache.delete(cacheKey));
      if (rsaPrivateJwkCache.size >= maxRsaPrivateJwkCacheSize) {
        rsaPrivateJwkCache.delete(rsaPrivateJwkCache.keys().next().value!);
      }
      rsaPrivateJwkCache.set(cacheKey, cached);
    }
    return [await cached];
  }

  const perAudienceSecret = getHashOfJwkInfo("stack-jwk-audience-secret");
  const perAudienceKid = getHashOfJwkInfo("stack-jwk-kid").slice(0, 12);

  const oldPerAudienceSecret = oldGetPerAudienceSecret({ audience: options.audience });
  const oldPerAudienceKid = oldGetKid({ secret: oldPerAudienceSecret });

  return [
    // TODO next-release: make this not take precedence; then, in the release after that, remove it entirely
    await getPrivateJwkFromDerivedSecret(oldPerAudienceSecret, oldPerAudienceKid),

    await getPrivateJwkFromDerivedSecret(perAudienceSecret, perAudienceKid),
  ];
}

export type EcPublicJwk = Pick<EcPrivateJwk, "kty" | "alg" | "crv" | "x" | "y" | "kid">;
export type RsaPublicJwk = Pick<RsaPrivateJwk, "kty" | "alg" | "n" | "e" | "kid">;
export type PublicJwk = EcPublicJwk | RsaPublicJwk;
type PublicJwkOf<T extends PrivateJwk> = T extends RsaPrivateJwk ? RsaPublicJwk : EcPublicJwk;

export async function getPublicJwkSet<T extends PrivateJwk>(privateJwks: T[]): Promise<{ keys: PublicJwkOf<T>[] }> {
  return {
    keys: privateJwks.map((jwk: PrivateJwk): PublicJwk => jwk.kty === "RSA"
      ? pick(jwk, ["kty", "alg", "n", "e", "kid"])
      : pick(jwk, ["kty", "alg", "crv", "x", "y", "kid"])) as PublicJwkOf<T>[],
  };
}

function oldGetPerAudienceSecret(options: {
  audience: string,
}) {
  if (options.audience === "kid") {
    throw new HexclaveAssertionError("You cannot use the 'kid' audience for a per-audience secret, see comment below in jwt.tsx");
  }
  return jose.base64url.encode(
    crypto
      .createHash('sha256')
      // TODO we should prefix a string like "stack-audience-secret" before we hash so you can't use `getKid(...)` to get the secret for eg. the "kid" audience if the same secret value is used
      // Sadly doing this modification is a bit annoying as we need to leave the old keys to be valid for a little longer
      .update(JSON.stringify([getHexclaveServerSecret(), options.audience]))
      .digest()
  );
};

export function oldGetKid(options: {
  secret: string,
}) {
  return jose.base64url.encode(
    crypto
      .createHash('sha256')
      .update(JSON.stringify([options.secret, "kid"]))  // TODO see above in getPerAudienceSecret
      .digest()
  ).slice(0, 12);
}

import.meta.vitest?.test("ES256 JWKs always use full-length coordinates", async ({ expect }) => {
  const originalSecret = process.env.STACK_SERVER_SECRET;
  process.env.STACK_SERVER_SECRET = jose.base64url.encode("test secret for JWK padding");
  try {
    for (let i = 0; i < 500; i++) {
      for (const jwk of await getPrivateJwks({ audience: `audience-${i}` })) {
        if (jwk.kty !== "EC") throw new Error("Expected an EC key");
        expect([jwk.x, jwk.y, jwk.d].map((value) => jose.base64url.decode(value).length)).toEqual([32, 32, 32]);
      }
    }
  } finally {
    if (originalSecret === undefined) {
      delete process.env.STACK_SERVER_SECRET;
    } else {
      process.env.STACK_SERVER_SECRET = originalSecret;
    }
  }
});
