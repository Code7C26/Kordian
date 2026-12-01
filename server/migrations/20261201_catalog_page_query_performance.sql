-- Inline offer filters and use indexed base-table lookups in the catalog RPC.
BEGIN;

DO $migration$
DECLARE
  function_definition text;
  old_offer_rows text := 'offer_rows AS (';
  new_offer_rows text := 'offer_rows AS NOT MATERIALIZED (';
  old_store_lookup text :=
    'FROM[[:space:]]+offer_rows[[:space:]]+matching_offer'
    || '[[:space:]]+WHERE[[:space:]]+matching_offer\.product_id[[:space:]]*=[[:space:]]*p\.id'
    || '[[:space:]]+AND[[:space:]]+matching_offer\.supermarket[[:space:]]*=[[:space:]]*prm\.supermarket';
  new_store_lookup text := $new$FROM public.offers matching_offer
        JOIN public.catalog_offer_price_summary matching_summary
          ON matching_summary.offer_id = matching_offer.id
        WHERE matching_offer.product_id = p.id
          AND matching_offer.supermarket = prm.supermarket$new$;
  old_valid_lookup text :=
    'FROM[[:space:]]+offer_rows[[:space:]]+o'
    || '[[:space:]]+WHERE[[:space:]]+o\.product_id[[:space:]]*=[[:space:]]*p\.id'
    || '[[:space:]]+AND[[:space:]]+o\.normalized_price[[:space:]]*>[[:space:]]*0'
    || '[[:space:]]+AND[[:space:]]+nullif\(btrim\(coalesce\(o\.supermarket,[[:space:]]*''''\)\),[[:space:]]*''''\)[[:space:]]+IS[[:space:]]+NOT[[:space:]]+NULL';
  new_valid_lookup text := $new$FROM public.offers o
            JOIN public.catalog_offer_price_summary summary ON summary.offer_id = o.id
            WHERE o.product_id = p.id
              AND summary.normalized_price > 0
              AND nullif(btrim(coalesce(o.supermarket, '')), '') IS NOT NULL$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.catalog_products_page(integer, integer, text, text, text, text, text, text, numeric, boolean, bigint[], text, text, boolean)'::regprocedure
  )
  INTO function_definition;

  IF function_definition IS NULL THEN
    RAISE EXCEPTION 'Function public.catalog_products_page was not found';
  END IF;

  IF strpos(function_definition, old_offer_rows) > 0 THEN
    function_definition := replace(function_definition, old_offer_rows, new_offer_rows);
  ELSIF strpos(function_definition, new_offer_rows) = 0 THEN
    RAISE EXCEPTION 'Expected offer_rows CTE was not found; no changes applied';
  END IF;

  IF function_definition ~* old_store_lookup THEN
    function_definition := regexp_replace(function_definition, old_store_lookup, new_store_lookup, 'i');
  ELSIF strpos(function_definition, new_store_lookup) = 0 THEN
    RAISE EXCEPTION 'Expected supermarket offer lookup was not found; no changes applied';
  END IF;

  IF function_definition ~* old_valid_lookup THEN
    function_definition := regexp_replace(function_definition, old_valid_lookup, new_valid_lookup, 'i');
  ELSIF strpos(function_definition, new_valid_lookup) = 0 THEN
    RAISE EXCEPTION 'Expected valid-offer lookup was not found; no changes applied';
  END IF;

  EXECUTE function_definition;
END;
$migration$;

COMMIT;
