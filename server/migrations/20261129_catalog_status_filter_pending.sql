DO $migration$
DECLARE
  function_oid regprocedure;
  function_definition text;
  pending_filter_pattern text := 'NOT[[:space:]]+price_status_pending[[:space:]]+AND[[:space:]]*\(';
BEGIN
  function_oid := to_regprocedure(
    'public.catalog_products_page(integer, integer, text, text, text, text, text, text, numeric, boolean, bigint[], text, text, boolean)'
  );
  IF function_oid IS NULL THEN
    RAISE EXCEPTION 'Function public.catalog_products_page was not found';
  END IF;

  SELECT pg_get_functiondef(function_oid) INTO function_definition;
  IF function_definition ~* pending_filter_pattern THEN
    function_definition := regexp_replace(function_definition, pending_filter_pattern, '', 'gi');
    IF function_definition ~* pending_filter_pattern THEN
      RAISE EXCEPTION 'Could not remove the pending-status filter from public.catalog_products_page';
    END IF;
    EXECUTE function_definition;
  END IF;
END;
$migration$;
