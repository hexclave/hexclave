import crypto from "crypto";
import elliptic from "elliptic";
import { encodeBase64Url } from "./bytes";
import { HexclaveAssertionError } from "./errors";
import { rsaJwtSigningKeyBits, type EcJwtSigningAlgorithm, type RsaJwtSigningAlgorithm } from "./jwt-algorithms";

// Deterministic derivation of JWT signing keys from a secret seed. Signing keys are never stored; every backend
// instance re-derives the same key pair from the server secret, so the derivation must be fully deterministic.

export type EcPrivateJwk = {
  kty: "EC",
  alg: EcJwtSigningAlgorithm,
  crv: "P-256" | "P-384" | "P-521",
  kid: string,
  d: string,
  x: string,
  y: string,
};

export type RsaPrivateJwk = {
  kty: "RSA",
  alg: RsaJwtSigningAlgorithm,
  kid: string,
  n: string,
  e: string,
  d: string,
  p: string,
  q: string,
  dp: string,
  dq: string,
  qi: string,
};

/**
 * HMAC-SHA512 in counter mode, used as a deterministic random bit generator.
 */
function createDeterministicByteStream(seed: Uint8Array, label: string) {
  let counter = 0;
  let buffer = Buffer.alloc(0);
  return {
    read(length: number): Buffer {
      while (buffer.length < length) {
        const block = crypto.createHmac("sha512", seed).update(`${label}\0${counter++}`).digest();
        buffer = Buffer.concat([buffer, block]);
      }
      const result = buffer.subarray(0, length);
      buffer = buffer.subarray(length);
      return result;
    },
  };
}
type DeterministicByteStream = ReturnType<typeof createDeterministicByteStream>;

function bytesToBigInt(bytes: Uint8Array): bigint {
  if (bytes.length === 0) return 0n;
  return BigInt("0x" + Buffer.from(bytes).toString("hex"));
}

function bigIntToBytes(value: bigint, length?: number): Buffer {
  if (value < 0n) throw new HexclaveAssertionError("Cannot encode a negative integer");
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  const bytes = Buffer.from(hex, "hex");
  if (length === undefined) return bytes;
  if (bytes.length > length) throw new HexclaveAssertionError("Integer does not fit into the requested length", { length });
  return Buffer.concat([Buffer.alloc(length - bytes.length), bytes]);
}

function readBigInt(stream: DeterministicByteStream, bits: number): bigint {
  const bytes = stream.read(Math.ceil(bits / 8));
  return bytesToBigInt(bytes) >> BigInt(bytes.length * 8 - bits);
}

const ecCurves = {
  ES256: { ellipticName: "p256", nodeName: "prime256v1", crv: "P-256", byteLength: 32 },
  ES384: { ellipticName: "p384", nodeName: "secp384r1", crv: "P-384", byteLength: 48 },
  ES512: { ellipticName: "p521", nodeName: "secp521r1", crv: "P-521", byteLength: 66 },
} as const;

const ecCurveOrders = new Map<EcJwtSigningAlgorithm, bigint>();
function getEcCurveOrder(algorithm: EcJwtSigningAlgorithm): bigint {
  let order = ecCurveOrders.get(algorithm);
  if (order === undefined) {
    order = BigInt("0x" + new elliptic.ec(ecCurves[algorithm].ellipticName).n!.toString(16));
    ecCurveOrders.set(algorithm, order);
  }
  return order;
}

/**
 * Derives an EC key pair whose private scalar is uniformly distributed in [1, n - 1] (up to a negligible bias).
 */
export function deriveEcPrivateJwk(options: { seed: Uint8Array, algorithm: EcJwtSigningAlgorithm, kid: string }): EcPrivateJwk {
  const curve = ecCurves[options.algorithm];
  const order = getEcCurveOrder(options.algorithm);
  const stream = createDeterministicByteStream(options.seed, `ec-private-key:${options.algorithm}`);
  // 128 extra bits make the modulo bias negligible
  const privateScalar = readBigInt(stream, curve.byteLength * 8 + 128) % (order - 1n) + 1n;

  const privateKeyBytes = bigIntToBytes(privateScalar, curve.byteLength);
  // OpenSSL computes the public point much faster than a pure-JS implementation; the result is the uncompressed point
  // 0x04 || x || y
  const ecdh = crypto.createECDH(curve.nodeName);
  ecdh.setPrivateKey(privateKeyBytes);
  const publicPoint = ecdh.getPublicKey();
  if (publicPoint.length !== 1 + 2 * curve.byteLength || publicPoint[0] !== 0x04) {
    throw new HexclaveAssertionError("Unexpected EC public key encoding", { length: publicPoint.length });
  }
  return {
    kty: "EC",
    alg: options.algorithm,
    crv: curve.crv,
    kid: options.kid,
    d: encodeBase64Url(privateKeyBytes),
    x: encodeBase64Url(publicPoint.subarray(1, 1 + curve.byteLength)),
    y: encodeBase64Url(publicPoint.subarray(1 + curve.byteLength)),
  };
}

const rsaPublicExponent = 65537n;
const smallPrimes = (() => {
  const result: number[] = [];
  for (let candidate = 3; result.length < 2048; candidate += 2) {
    if (result.every((p) => p * p > candidate || candidate % p !== 0)) result.push(candidate);
  }
  return result;
})();

function modInverse(value: bigint, modulus: bigint): bigint {
  let [oldR, r] = [value % modulus, modulus];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
  }
  if (oldR !== 1n) throw new HexclaveAssertionError("Value is not invertible");
  return (oldS % modulus + modulus) % modulus;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function isProbablePrime(candidate: bigint): Promise<boolean> {
  // OpenSSL's Miller-Rabin implementation, which picks a number of rounds that gives an error probability below 2^-128.
  // It runs on the libuv thread pool, so it doesn't block the event loop. Its witnesses are random, but a composite is
  // only accepted with negligible probability, so the derived key is still deterministic in practice.
  return new Promise((resolve, reject) => {
    // 64 rounds bound the false-positive probability by 4^-64 = 2^-128 (Node's default only guarantees 2^-64)
    crypto.checkPrime(candidate, { checks: 64 }, (error, result) => error ? reject(error) : resolve(result));
  });
}

/**
 * Generates a probable prime with exactly `bits` bits whose two most significant bits are set (so the product of two
 * such primes has exactly 2 * bits bits), and for which gcd(p - 1, e) = 1.
 *
 * Uses an incremental search from a random starting point with a small-prime sieve, followed by Miller-Rabin tests.
 */
async function generateRsaPrime(stream: DeterministicByteStream, bits: number): Promise<bigint> {
  const topBits = 3n << BigInt(bits - 2);
  const maxValue = (1n << BigInt(bits)) - 1n;
  while (true) {
    const start = readBigInt(stream, bits) | topBits | 1n;
    const residues = smallPrimes.map((p) => Number(start % BigInt(p)));
    const exponentResidue = Number(start % rsaPublicExponent);
    for (let offset = 0; offset < 1 << 16; offset += 2) {
      const candidate = start + BigInt(offset);
      if (candidate > maxValue) break;
      if ((exponentResidue + offset) % Number(rsaPublicExponent) === 1) continue;
      let divisible = false;
      for (let i = 0; i < smallPrimes.length; i++) {
        if ((residues[i] + offset) % smallPrimes[i] === 0) {
          divisible = true;
          break;
        }
      }
      if (divisible) continue;
      if (await isProbablePrime(candidate)) {
        return candidate;
      }
    }
  }
}

/**
 * Derives a 3072-bit RSA key pair (e = 65537) deterministically from the given seed.
 *
 * This is CPU-heavy (typically a few hundred milliseconds, occasionally more), so callers should cache the result.
 */
export async function deriveRsaPrivateJwk(options: { seed: Uint8Array, algorithm: RsaJwtSigningAlgorithm, kid: string }): Promise<RsaPrivateJwk> {
  const stream = createDeterministicByteStream(options.seed, `rsa-private-key:${options.algorithm}:${rsaJwtSigningKeyBits}`);
  const primeBits = rsaJwtSigningKeyBits / 2;
  let p: bigint, q: bigint;
  do {
    p = await generateRsaPrime(stream, primeBits);
    q = await generateRsaPrime(stream, primeBits);
    // FIPS 186-5 requires |p - q| > 2^(nlen/2 - 100)
  } while ((p > q ? p - q : q - p) <= 1n << BigInt(primeBits - 100));
  if (p < q) [p, q] = [q, p];

  const n = p * q;
  const lambda = (p - 1n) * (q - 1n) / gcd(p - 1n, q - 1n);
  const d = modInverse(rsaPublicExponent, lambda);
  if (n.toString(2).length !== rsaJwtSigningKeyBits) {
    throw new HexclaveAssertionError("Derived RSA modulus has an unexpected size", { bits: n.toString(2).length });
  }

  return {
    kty: "RSA",
    alg: options.algorithm,
    kid: options.kid,
    n: encodeBase64Url(bigIntToBytes(n)),
    e: encodeBase64Url(bigIntToBytes(rsaPublicExponent)),
    d: encodeBase64Url(bigIntToBytes(d)),
    p: encodeBase64Url(bigIntToBytes(p)),
    q: encodeBase64Url(bigIntToBytes(q)),
    dp: encodeBase64Url(bigIntToBytes(d % (p - 1n))),
    dq: encodeBase64Url(bigIntToBytes(d % (q - 1n))),
    qi: encodeBase64Url(bigIntToBytes(modInverse(q, p))),
  };
}

import.meta.vitest?.describe("JWT signing key derivation", () => {
  const { test, expect } = import.meta.vitest!;
  const seed = new TextEncoder().encode("test seed");

  const signAndVerify = (jwk: EcPrivateJwk | RsaPrivateJwk) => {
    const privateKey = crypto.createPrivateKey({ key: jwk, format: "jwk" });
    const publicKey = crypto.createPublicKey(privateKey);
    const hash = `sha${jwk.alg.slice(2)}`;
    const message = Buffer.from("hello");
    const signature = crypto.sign(hash, message, privateKey);
    return crypto.verify(hash, message, publicKey, signature);
  };

  test.each(["ES256", "ES384", "ES512"] as const)("derives a valid, deterministic %s key", (algorithm) => {
    const jwk = deriveEcPrivateJwk({ seed, algorithm, kid: "kid" });
    expect(deriveEcPrivateJwk({ seed, algorithm, kid: "kid" })).toEqual(jwk);
    expect(deriveEcPrivateJwk({ seed: new TextEncoder().encode("other seed"), algorithm, kid: "kid" }).d).not.toEqual(jwk.d);
    expect(signAndVerify(jwk)).toBe(true);
    // the public key must match the one Node derives from the private scalar
    const nodeJwk = crypto.createPublicKey(crypto.createPrivateKey({ key: jwk, format: "jwk" })).export({ format: "jwk" });
    expect(nodeJwk).toMatchObject({ crv: jwk.crv, x: jwk.x, y: jwk.y });
  });

  test("derives a valid, deterministic 3072-bit RSA key", { timeout: 60_000 }, async () => {
    const jwk = await deriveRsaPrivateJwk({ seed, algorithm: "RS256", kid: "kid" });
    expect(await deriveRsaPrivateJwk({ seed, algorithm: "RS256", kid: "kid" })).toEqual(jwk);
    expect(Buffer.from(jwk.n, "base64url").length * 8).toBe(3072);
    expect(jwk.e).toBe("AQAB");
    expect(signAndVerify(jwk)).toBe(true);
    // a different algorithm uses a different key
    const otherJwk = await deriveRsaPrivateJwk({ seed, algorithm: "RS384", kid: "kid" });
    expect(otherJwk.n).not.toEqual(jwk.n);
    expect(signAndVerify(otherJwk)).toBe(true);
  });
});
