SET LOCAL lock_timeout = '3s';

ALTER TABLE "Team" ADD COLUMN "credentialEpoch" UUID;

-- Metadata-only constant for existing rows; membership versions also bind
-- tenancy, team and user. Set the volatile default separately to avoid a rewrite.
ALTER TABLE "TeamMember" ADD COLUMN "membershipId" UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';
ALTER TABLE "TeamMember" ALTER COLUMN "membershipId" SET DEFAULT gen_random_uuid();

ALTER TABLE "ProjectUserAuthorizationCode" ADD COLUMN "teamSso" JSONB;

ALTER TABLE "ProjectApiKey"
    ADD COLUMN "memberTeamId" UUID,
    ADD CONSTRAINT "ProjectApiKey_owner_check" CHECK (
        -- Only constrain the new key type. Legacy rows may predate owner validation.
        "memberTeamId" IS NULL OR ("projectUserId" IS NOT NULL AND "teamId" IS NULL)
    ) NOT VALID,
    ADD CONSTRAINT "ProjectApiKey_tenancyId_projectUserId_memberTeamId_fkey"
        FOREIGN KEY ("tenancyId", "projectUserId", "memberTeamId")
        REFERENCES "TeamMember"("tenancyId", "projectUserId", "teamId")
        ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
