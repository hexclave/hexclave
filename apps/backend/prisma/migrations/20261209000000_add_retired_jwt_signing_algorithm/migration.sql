CREATE TABLE "RetiredJwtSigningAlgorithm" (
    "keyScope" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "acceptedUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetiredJwtSigningAlgorithm_pkey" PRIMARY KEY ("keyScope","algorithm")
);

-- Before this migration, projects that had configured a signing algorithm accepted access tokens signed with every EC
-- algorithm. Keep accepting the EC algorithms they don't sign with for a while, so tokens issued before the deployment
-- stay valid until they expire.
INSERT INTO "RetiredJwtSigningAlgorithm" ("keyScope", "algorithm", "acceptedUntil", "createdAt", "updatedAt")
SELECT
    'project:' || "configured"."id",
    "ec"."algorithm",
    (NOW() AT TIME ZONE 'UTC') + INTERVAL '15 minutes',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM (
    SELECT
        "id",
        COALESCE(
            "projectConfigOverride" ->> 'project.jwtSigningAlgorithm',
            "projectConfigOverride" -> 'project' ->> 'jwtSigningAlgorithm'
        ) AS "algorithm"
    FROM "Project"
) AS "configured"
CROSS JOIN (VALUES ('ES256'), ('ES384'), ('ES512')) AS "ec" ("algorithm")
WHERE "configured"."algorithm" IS NOT NULL
    AND "configured"."algorithm" <> "ec"."algorithm";
