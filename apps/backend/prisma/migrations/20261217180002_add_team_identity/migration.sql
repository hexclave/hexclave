SET LOCAL lock_timeout = '3s';

CREATE TABLE "TeamIdentity" (
    "tenancyId" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "providerId" TEXT NOT NULL,
    "providerFingerprint" TEXT NOT NULL,
    "requireSso" BOOLEAN NOT NULL DEFAULT false,
    "autoJoin" BOOLEAN NOT NULL DEFAULT false,
    "defaultPermissionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "scimTokenHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamIdentity_pkey" PRIMARY KEY ("tenancyId", "teamId"),
    CONSTRAINT "TeamIdentity_tenancyId_teamId_fkey" FOREIGN KEY ("tenancyId", "teamId")
        REFERENCES "Team"("tenancyId", "teamId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TeamIdentity_scimTokenHash_key" ON "TeamIdentity"("scimTokenHash");
CREATE UNIQUE INDEX "TeamIdentity_tenancyId_providerId_key" ON "TeamIdentity"("tenancyId", "providerId");

CREATE TABLE "TeamDirectoryUser" (
    "tenancyId" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "id" UUID NOT NULL,
    "externalId" TEXT,
    "userName" TEXT NOT NULL,
    "displayName" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "projectUserId" UUID,
    "subject" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamDirectoryUser_pkey" PRIMARY KEY ("tenancyId", "teamId", "id"),
    CONSTRAINT "TeamDirectoryUser_userName_check" CHECK ("userName" <> '' AND "userName" = lower(btrim("userName"))),
    CONSTRAINT "TeamDirectoryUser_tenancyId_teamId_fkey" FOREIGN KEY ("tenancyId", "teamId")
        REFERENCES "TeamIdentity"("tenancyId", "teamId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamDirectoryUser_tenancyId_projectUserId_fkey" FOREIGN KEY ("tenancyId", "projectUserId")
        REFERENCES "ProjectUser"("tenancyId", "projectUserId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TeamDirectoryUser_tenancyId_teamId_userName_key" ON "TeamDirectoryUser"("tenancyId", "teamId", "userName");
CREATE UNIQUE INDEX "TeamDirectoryUser_tenancyId_teamId_externalId_key" ON "TeamDirectoryUser"("tenancyId", "teamId", "externalId");
CREATE UNIQUE INDEX "TeamDirectoryUser_tenancyId_teamId_subject_key" ON "TeamDirectoryUser"("tenancyId", "teamId", "subject");
CREATE UNIQUE INDEX "TeamDirectoryUser_tenancyId_teamId_projectUserId_key" ON "TeamDirectoryUser"("tenancyId", "teamId", "projectUserId");
CREATE INDEX "TeamDirectoryUser_tenancyId_projectUserId_idx" ON "TeamDirectoryUser"("tenancyId", "projectUserId");

CREATE TABLE "TeamIdentityGrant" (
    "tenancyId" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "projectUserId" UUID NOT NULL,
    "refreshTokenId" UUID NOT NULL,

    CONSTRAINT "TeamIdentityGrant_pkey" PRIMARY KEY ("tenancyId", "teamId", "refreshTokenId"),
    CONSTRAINT "TeamIdentityGrant_tenancyId_teamId_fkey" FOREIGN KEY ("tenancyId", "teamId")
        REFERENCES "TeamIdentity"("tenancyId", "teamId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamIdentityGrant_tenancyId_projectUserId_teamId_fkey" FOREIGN KEY ("tenancyId", "projectUserId", "teamId")
        REFERENCES "TeamMember"("tenancyId", "projectUserId", "teamId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamIdentityGrant_tenancyId_refreshTokenId_projectUserId_fkey" FOREIGN KEY ("tenancyId", "refreshTokenId", "projectUserId")
        REFERENCES "ProjectUserRefreshToken"("tenancyId", "id", "projectUserId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TeamIdentityGrant_tenancyId_projectUserId_teamId_idx" ON "TeamIdentityGrant"("tenancyId", "projectUserId", "teamId");
CREATE INDEX "TeamIdentityGrant_tenancyId_refreshTokenId_idx" ON "TeamIdentityGrant"("tenancyId", "refreshTokenId");
