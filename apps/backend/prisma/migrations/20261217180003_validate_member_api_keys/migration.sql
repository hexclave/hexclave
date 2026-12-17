SET LOCAL lock_timeout = '3s';

ALTER TABLE "ProjectApiKey"
    VALIDATE CONSTRAINT "ProjectApiKey_owner_check",
    VALIDATE CONSTRAINT "ProjectApiKey_tenancyId_projectUserId_memberTeamId_fkey";
