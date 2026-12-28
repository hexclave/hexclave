-- SINGLE_STATEMENT_SENTINEL
DO $$
DECLARE
  existing RECORD;
BEGIN
  FOR existing IN
    SELECT
      index_relation.relname AS index_name,
      table_relation.relname = 'ContactChannel'
        AND access_method.amname = 'gin'
        AND NOT index_metadata.indisunique
        AND index_metadata.indnatts = 1
        AND index_metadata.indpred IS NULL
        AND index_metadata.indexprs IS NULL
        AND key_column.attname = 'value'
        AND operator_class.opcname = 'gin_trgm_ops' AS matches
    FROM pg_class index_relation
    JOIN pg_namespace index_namespace ON index_namespace.oid = index_relation.relnamespace
    LEFT JOIN pg_index index_metadata ON index_metadata.indexrelid = index_relation.oid
    LEFT JOIN pg_class table_relation ON table_relation.oid = index_metadata.indrelid
    LEFT JOIN pg_am access_method ON access_method.oid = index_relation.relam
    LEFT JOIN pg_attribute key_column ON key_column.attrelid = index_metadata.indrelid AND key_column.attnum = index_metadata.indkey[0]
    LEFT JOIN pg_opclass operator_class ON operator_class.oid = index_metadata.indclass[0]
    WHERE index_namespace.nspname = current_schema()
      AND index_relation.relname IN ('ContactChannel_value_trgm_idx', 'ContactChannel_value_trgm_idx_invalid')
  LOOP
    IF existing.matches IS NOT TRUE THEN
      RAISE EXCEPTION 'Relation % exists but is not the expected trigram index on ContactChannel(value); refusing to drop it', existing.index_name;
    END IF;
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
DROP INDEX CONCURRENTLY IF EXISTS /* SCHEMA_NAME_SENTINEL */."ContactChannel_value_trgm_idx_invalid";

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  IF EXISTS (
    SELECT 1
    FROM pg_index index_metadata
    JOIN pg_class index_relation ON index_relation.oid = index_metadata.indexrelid
    JOIN pg_namespace index_namespace ON index_namespace.oid = index_relation.relnamespace
    WHERE index_namespace.nspname = current_schema()
      AND index_relation.relname = 'ContactChannel_value_trgm_idx'
      AND NOT (index_metadata.indisvalid AND index_metadata.indisready)
  ) THEN
    ALTER INDEX "ContactChannel_value_trgm_idx" RENAME TO "ContactChannel_value_trgm_idx_invalid";
  END IF;
END
$$;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
DROP INDEX CONCURRENTLY IF EXISTS /* SCHEMA_NAME_SENTINEL */."ContactChannel_value_trgm_idx_invalid";

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactChannel_value_trgm_idx"
  ON /* SCHEMA_NAME_SENTINEL */."ContactChannel" USING gin ("value" public.gin_trgm_ops);

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
-- RUN_OUTSIDE_TRANSACTION_SENTINEL
RESET statement_timeout;

-- SPLIT_STATEMENT_SENTINEL
-- SINGLE_STATEMENT_SENTINEL
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index index_metadata
    JOIN pg_class index_relation ON index_relation.oid = index_metadata.indexrelid
    JOIN pg_namespace index_namespace ON index_namespace.oid = index_relation.relnamespace
    WHERE index_namespace.nspname = current_schema()
      AND index_relation.relname = 'ContactChannel_value_trgm_idx'
      AND index_metadata.indisvalid
      AND index_metadata.indisready
  ) THEN
    RAISE EXCEPTION 'ContactChannel_value_trgm_idx did not finish as a valid index';
  END IF;
END
$$;
