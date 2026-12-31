-- Dropping an index needs a brief ACCESS EXCLUSIVE lock; fail fast instead of queueing every passkey read behind it.
SET LOCAL lock_timeout = '3s';

DROP INDEX "PasskeyAuthMethod_tenancyId_projectUserId_key";
