-- Team-wide reads omit projectUserId, the second column of the existing user-first keys.
-- Repair interrupted concurrent builds only on the expected tables. A valid index may
-- already exist if an operator built it ahead of this migration or a later step failed.
-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
DECLARE
  remnant record;
BEGIN
  -- Do not queue a cleanup lock behind a long-running query.
  PERFORM set_config('lock_timeout', '1s', true);
  FOR remnant IN
    SELECT n.nspname, idx.relname
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = idx.relnamespace
    WHERE n.nspname = current_schema()
      AND (tbl.relname, idx.relname) IN (
        ('TeamMember', 'TeamMember_tenancyId_teamId_idx'),
        ('TeamMemberDirectPermission', 'TeamMemberDirectPermission_tenancyId_teamId_idx')
      )
      AND NOT (i.indisvalid AND i.indisready)
  LOOP
    EXECUTE format('DROP INDEX %I.%I', remnant.nspname, remnant.relname);
  END LOOP;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
SET statement_timeout = 0;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE INDEX CONCURRENTLY IF NOT EXISTS "TeamMember_tenancyId_teamId_idx"
  ON /* SCHEMA_NAME_SENTINEL */."TeamMember"("tenancyId", "teamId");

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE INDEX CONCURRENTLY IF NOT EXISTS "TeamMemberDirectPermission_tenancyId_teamId_idx"
  ON /* SCHEMA_NAME_SENTINEL */."TeamMemberDirectPermission"("tenancyId", "teamId");

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
RESET statement_timeout;
