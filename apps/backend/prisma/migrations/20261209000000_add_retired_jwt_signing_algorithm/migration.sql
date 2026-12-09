CREATE TABLE "RetiredJwtSigningAlgorithm" (
    "keyScope" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "acceptedUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetiredJwtSigningAlgorithm_pkey" PRIMARY KEY ("keyScope","algorithm")
);
