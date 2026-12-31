-- Adding a nullable column without a default only changes metadata, but still needs a brief ACCESS EXCLUSIVE lock; fail
-- fast instead of queueing every passkey read behind it.
SET LOCAL lock_timeout = '3s';

ALTER TABLE "PasskeyAuthMethod" ADD COLUMN "displayName" TEXT;
