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

-- An unvalidated CHECK would also reject revocations of legacy keys with
-- malformed owners. Validate inserts and any UPDATE assigning an owner or
-- scope column, even if it assigns the existing value.
-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
CREATE FUNCTION enforce_project_api_key_owner() RETURNS trigger AS $$
BEGIN
    IF NEW."memberTeamId" IS NULL AND num_nonnulls(NEW."projectUserId", NEW."teamId") <> 1 THEN
        RAISE EXCEPTION 'ProjectApiKey_unscoped_owner_check: expected exactly one owner'
            USING ERRCODE = '23514', CONSTRAINT = 'ProjectApiKey_unscoped_owner_check';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- SPLIT_STATEMENT_SENTINEL
CREATE TRIGGER project_api_key_owner_guard
BEFORE INSERT OR UPDATE OF "projectUserId", "teamId", "memberTeamId" ON "ProjectApiKey"
FOR EACH ROW EXECUTE FUNCTION enforce_project_api_key_owner();
