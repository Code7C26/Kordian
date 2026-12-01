BEGIN;

CREATE INDEX IF NOT EXISTS price_update_log_changes_product_gin_idx
  ON public.price_update_log
  USING gin (changes jsonb_path_ops);

CREATE OR REPLACE FUNCTION public.get_product_price_status_refresh_history(
  p_product_ids integer[]
)
RETURNS TABLE (
  updated_at timestamptz,
  changes jsonb
)
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
  SELECT DISTINCT history.updated_at, history.changes
  FROM (
    SELECT DISTINCT requested.product_id
    FROM unnest(COALESCE(p_product_ids, ARRAY[]::integer[])) AS requested(product_id)
  ) AS target
  CROSS JOIN LATERAL (
    SELECT log.updated_at, log.changes
    FROM public.price_update_log AS log
    WHERE log.changes @> jsonb_build_array(jsonb_build_object('productId', target.product_id))
      OR log.changes @> jsonb_build_array(jsonb_build_object('productId', target.product_id::text))
  ) AS history
  ORDER BY history.updated_at;
$function$;

REVOKE ALL ON FUNCTION public.get_product_price_status_refresh_history(integer[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_product_price_status_refresh_history(integer[])
  TO service_role;

COMMIT;
