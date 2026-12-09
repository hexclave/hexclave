// Kept free of Node-only imports so it can be used by the config schema and client code.

export const ecJwtSigningAlgorithms = ["ES256", "ES384", "ES512"] as const;
export const rsaJwtSigningAlgorithms = ["RS256", "RS384", "RS512"] as const;
export const jwtSigningAlgorithms = [...ecJwtSigningAlgorithms, ...rsaJwtSigningAlgorithms] as const;

export type JwtSigningAlgorithm = typeof jwtSigningAlgorithms[number];
export type EcJwtSigningAlgorithm = typeof ecJwtSigningAlgorithms[number];
export type RsaJwtSigningAlgorithm = typeof rsaJwtSigningAlgorithms[number];

/** The algorithm of projects that never configured one (all projects created before signing algorithms were configurable). */
export const defaultJwtSigningAlgorithm = "ES256" satisfies JwtSigningAlgorithm;

/** The algorithm that projects created from the dashboard start with. */
export const newProjectJwtSigningAlgorithm = "ES384" satisfies JwtSigningAlgorithm;

/** Modulus size used for all RSA signing keys (RS256, RS384, and RS512). */
export const rsaJwtSigningKeyBits = 3072;

export function isJwtSigningAlgorithm(value: unknown): value is JwtSigningAlgorithm {
  return typeof value === "string" && (jwtSigningAlgorithms as readonly string[]).includes(value);
}

export function isRsaJwtSigningAlgorithm(value: unknown): value is RsaJwtSigningAlgorithm {
  return typeof value === "string" && (rsaJwtSigningAlgorithms as readonly string[]).includes(value);
}

export const jwtSigningAlgorithmDescriptions = {
  ES256: "ECDSA with P-256 and SHA-256",
  ES384: "ECDSA with P-384 and SHA-384",
  ES512: "ECDSA with P-521 and SHA-512",
  RS256: `RSASSA-PKCS1-v1_5 with a ${rsaJwtSigningKeyBits}-bit key and SHA-256`,
  RS384: `RSASSA-PKCS1-v1_5 with a ${rsaJwtSigningKeyBits}-bit key and SHA-384`,
  RS512: `RSASSA-PKCS1-v1_5 with a ${rsaJwtSigningKeyBits}-bit key and SHA-512`,
} satisfies Record<JwtSigningAlgorithm, string>;
