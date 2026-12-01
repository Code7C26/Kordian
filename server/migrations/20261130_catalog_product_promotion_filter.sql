DO $migration$
DECLARE
  function_oid regprocedure;
  function_definition text;
  old_filter text := $pattern$p.name !~* '\m(env[ií]os?|entrega|delivery|shipping|oferta|promoci[oó]n(es)?)\M'$pattern$;
  new_filter text := $pattern$p.name !~* '\m(env[ií]os?|entrega|delivery|shipping|oferta|promo|promoci[oó]n(es)?)\M'$pattern$;
BEGIN
  function_oid := to_regprocedure(
    'public.catalog_products_page(integer, integer, text, text, text, text, text, text, numeric, boolean, bigint[], text, text, boolean)'
  );
  IF function_oid IS NULL THEN
    RAISE EXCEPTION 'Function public.catalog_products_page was not found';
  END IF;

  SELECT pg_get_functiondef(function_oid) INTO function_definition;
  IF position(new_filter IN function_definition) > 0 THEN
    RETURN;
  END IF;
  IF position(old_filter IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Expected catalog product-name filter was not found; no changes applied';
  END IF;

  function_definition := replace(function_definition, old_filter, new_filter);
  EXECUTE function_definition;
END;
$migration$;
