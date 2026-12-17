-- Lead with tenancy and team for bulk revocation; the FK lookup matches all three columns.
-- Membership keys reference the team member; session grants reference the refresh token and its owner.
-- IF NOT EXISTS checks only the relation name. Check the catalog both before cleanup and
-- after the concurrent builds, which run in separate transactions on the same connection.
-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
CREATE TEMP VIEW team_identity_index_status AS
SELECT expected.index_name, idx.oid IS NOT NULL AS present,
       i.indisvalid AND i.indisready AS usable,
       tbl.relname = expected.table_name
         AND am.amname = 'btree' AND i.indisunique = expected.is_unique
         AND i.indpred IS NULL AND i.indexprs IS NULL
         AND i.indnatts = 3 AND i.indnkeyatts = 3
         AND first_key.attname = 'tenancyId' AND second_key.attname = expected.second_column
         AND third_key.attname = expected.third_column
         AND i.indoption[0] = 0 AND i.indoption[1] = 0 AND i.indoption[2] = 0 AS matches
FROM (VALUES
  ('ProjectApiKey', 'ProjectApiKey_tenancyId_memberTeamId_projectUserId_idx', false, 'memberTeamId', 'projectUserId'),
  ('ProjectUserRefreshToken', 'ProjectUserRefreshToken_tenancyId_id_projectUserId_key', true, 'id', 'projectUserId')
) AS expected(table_name, index_name, is_unique, second_column, third_column)
JOIN pg_namespace ns ON ns.nspname = current_schema()
LEFT JOIN pg_class idx ON idx.relnamespace = ns.oid AND idx.relname = expected.index_name
LEFT JOIN pg_index i ON i.indexrelid = idx.oid
LEFT JOIN pg_class tbl ON tbl.oid = i.indrelid
LEFT JOIN pg_am am ON am.oid = idx.relam
LEFT JOIN pg_attribute first_key ON first_key.attrelid = i.indrelid AND first_key.attnum = i.indkey[0]
LEFT JOIN pg_attribute second_key ON second_key.attrelid = i.indrelid AND second_key.attnum = i.indkey[1]
LEFT JOIN pg_attribute third_key ON third_key.attrelid = i.indrelid AND third_key.attnum = i.indkey[2];

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
DECLARE
  existing record;
BEGIN
  -- Do not queue a cleanup lock behind a long-running query.
  PERFORM set_config('lock_timeout', '1s', true);
  FOR existing IN SELECT * FROM pg_temp.team_identity_index_status WHERE present LOOP
    IF existing.matches IS NOT TRUE THEN
      RAISE EXCEPTION 'Relation % has an unexpected definition', existing.index_name;
    END IF;
    -- Only repair interrupted builds of the expected indexes.
    IF NOT existing.usable THEN
      EXECUTE format('DROP INDEX %I.%I', current_schema(), existing.index_name);
    END IF;
  END LOOP;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
-- The runner holds the migration advisory lock across both builds. Allow time for
-- two scans per index, but fail quickly on a blocker so a retry can resume safely.
SET statement_timeout = '15min';

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
SET lock_timeout = '5s';

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ProjectApiKey_tenancyId_memberTeamId_projectUserId_idx"
    ON /* SCHEMA_NAME_SENTINEL */."ProjectApiKey"("tenancyId", "memberTeamId", "projectUserId");

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "ProjectUserRefreshToken_tenancyId_id_projectUserId_key"
    ON /* SCHEMA_NAME_SENTINEL */."ProjectUserRefreshToken"("tenancyId", "id", "projectUserId");

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
RESET lock_timeout;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
RESET statement_timeout;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
DECLARE
  failed_index text;
BEGIN
  SELECT index_name INTO failed_index FROM pg_temp.team_identity_index_status
  WHERE (matches AND usable) IS NOT TRUE;
  IF FOUND THEN
    RAISE EXCEPTION 'Index % did not finish with the expected valid definition', failed_index;
  END IF;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
DROP VIEW pg_temp.team_identity_index_status;
