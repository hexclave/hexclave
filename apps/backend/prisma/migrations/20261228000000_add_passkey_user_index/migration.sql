-- Replaces the unique index on the same columns, which the next migration drops so that users can have multiple passkeys.
-- If a previous run failed mid-build, CREATE INDEX CONCURRENTLY leaves an INVALID index behind that IF NOT EXISTS
-- would silently keep, so drop such a remnant first.
-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = idx.relnamespace
    WHERE n.nspname = current_schema()
      AND idx.relname = 'PasskeyAuthMethod_tenancyId_projectUserId_idx'
      AND tbl.relname = 'PasskeyAuthMethod'
      AND NOT (i.indisvalid AND i.indisready)
  ) THEN
    DROP INDEX "PasskeyAuthMethod_tenancyId_projectUserId_idx";
  END IF;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
-- The concurrent build may exceed the default statement timeout. Lifted for this session only and restored below.
SET statement_timeout = 0;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
-- Unlike the one above, this lock timeout has to outlive a transaction. Fail quickly on a blocker, so a retry can resume safely.
SET lock_timeout = '5s';

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE INDEX CONCURRENTLY IF NOT EXISTS "PasskeyAuthMethod_tenancyId_projectUserId_idx"
  ON /* SCHEMA_NAME_SENTINEL */."PasskeyAuthMethod"("tenancyId", "projectUserId");

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
RESET lock_timeout;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
RESET statement_timeout;
