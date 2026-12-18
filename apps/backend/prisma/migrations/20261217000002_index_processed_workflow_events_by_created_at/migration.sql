-- Retention pruning deletes processed events older than a cutoff across all tenancies. No
-- index leads with createdAt, so every prune scanned the whole table. A partial index over
-- processed rows only lets the prune read just the expired range.
-- IF NOT EXISTS checks only the relation name. Check the catalog both before cleanup and
-- after the concurrent build, which run in separate transactions on the same connection.
-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
CREATE TEMP VIEW workflow_event_prune_index_status AS
SELECT expected.index_name, idx.oid IS NOT NULL AS present,
       i.indisvalid AND i.indisready AS usable,
       tbl.relname = expected.table_name
         AND am.amname = 'btree' AND NOT i.indisunique
         AND i.indexprs IS NULL
         AND pg_get_expr(i.indpred, i.indrelid) = '("processedAt" IS NOT NULL)'
         AND i.indnatts = 1 AND i.indnkeyatts = 1
         AND first_key.attname = 'createdAt'
         AND i.indoption[0] = 0 AS matches
FROM (VALUES
  ('WorkflowEvent', 'WorkflowEvent_processed_createdAt_idx')
) AS expected(table_name, index_name)
JOIN pg_namespace ns ON ns.nspname = current_schema()
LEFT JOIN pg_class idx ON idx.relnamespace = ns.oid AND idx.relname = expected.index_name
LEFT JOIN pg_index i ON i.indexrelid = idx.oid
LEFT JOIN pg_class tbl ON tbl.oid = i.indrelid
LEFT JOIN pg_am am ON am.oid = idx.relam
LEFT JOIN pg_attribute first_key ON first_key.attrelid = i.indrelid AND first_key.attnum = i.indkey[0];

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
DECLARE
  existing record;
BEGIN
  -- Do not queue a cleanup lock behind a long-running query.
  PERFORM set_config('lock_timeout', '1s', true);
  FOR existing IN SELECT * FROM pg_temp.workflow_event_prune_index_status WHERE present LOOP
    IF existing.matches IS NOT TRUE THEN
      RAISE EXCEPTION 'Relation % has an unexpected definition', existing.index_name;
    END IF;
    -- Only repair interrupted builds of the expected index.
    IF NOT existing.usable THEN
      EXECUTE format('DROP INDEX %I.%I', current_schema(), existing.index_name);
    END IF;
  END LOOP;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
-- The runner holds the migration advisory lock during the build. Allow time for two
-- table scans, but fail quickly on a blocker so a retry can resume safely.
SET statement_timeout = '15min';

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
SET lock_timeout = '5s';

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE INDEX CONCURRENTLY IF NOT EXISTS "WorkflowEvent_processed_createdAt_idx"
  ON /* SCHEMA_NAME_SENTINEL */."WorkflowEvent"("createdAt")
  WHERE "processedAt" IS NOT NULL;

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
  SELECT index_name INTO failed_index FROM pg_temp.workflow_event_prune_index_status
  WHERE (matches AND usable) IS NOT TRUE;
  IF FOUND THEN
    RAISE EXCEPTION 'Index % did not finish with the expected valid definition', failed_index;
  END IF;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
DROP VIEW pg_temp.workflow_event_prune_index_status;
