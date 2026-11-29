DO $migration$
DECLARE
  function_oid regprocedure;
  function_definition text;
  regular_status_pattern text := '\(prm\.price_status[[:space:]]*=[[:space:]]*''EN_PRECIO''[[:space:]]+AND[[:space:]]+visible_status[[:space:]]*=[[:space:]]*''EN_PRECIO''\)';
  inflated_status_pattern text := '\(prm\.price_status[[:space:]]*=[[:space:]]*''INFLADO''[[:space:]]+AND[[:space:]]+visible_status[[:space:]]*=[[:space:]]*''INFLADO''\)';
  discounted_regular_status_pattern text := 'prm\.price_status[[:space:]]*=[[:space:]]*''EN_PRECIO''[[:space:]]+AND[[:space:]]+visible_status[[:space:]]*=[[:space:]]*''EN_PRECIO''[[:space:]]+AND[[:space:]]+NOT[[:space:]]+has_discounted_offer';
  discounted_inflated_status_pattern text := 'prm\.price_status[[:space:]]*=[[:space:]]*''INFLADO''[[:space:]]+AND[[:space:]]+visible_status[[:space:]]*=[[:space:]]*''INFLADO''[[:space:]]+AND[[:space:]]+NOT[[:space:]]+has_discounted_offer';
  regular_status_replacement text := '(prm.price_status = ''EN_PRECIO'' AND visible_status = ''EN_PRECIO'' AND NOT has_discounted_offer)';
  inflated_status_replacement text := '(prm.price_status = ''INFLADO'' AND visible_status = ''INFLADO'' AND NOT has_discounted_offer)';
BEGIN
  function_oid := to_regprocedure(
    'public.catalog_products_page(integer, integer, text, text, text, text, text, text, numeric, boolean, bigint[], text, text, boolean)'
  );
  IF function_oid IS NULL THEN
    RAISE EXCEPTION 'Function public.catalog_products_page was not found';
  END IF;

  SELECT pg_get_functiondef(function_oid) INTO function_definition;

  IF function_definition !~* discounted_regular_status_pattern THEN
    IF function_definition !~* regular_status_pattern THEN
      RAISE EXCEPTION 'Could not locate regular-price status filter in public.catalog_products_page';
    END IF;
    function_definition := regexp_replace(function_definition, regular_status_pattern, regular_status_replacement, 'i');
  END IF;

  IF function_definition !~* discounted_inflated_status_pattern THEN
    IF function_definition !~* inflated_status_pattern THEN
      RAISE EXCEPTION 'Could not locate inflated status filter in public.catalog_products_page';
    END IF;
    function_definition := regexp_replace(function_definition, inflated_status_pattern, inflated_status_replacement, 'i');
  END IF;

  IF function_definition !~* discounted_regular_status_pattern
    OR function_definition !~* discounted_inflated_status_pattern THEN
    RAISE EXCEPTION 'Could not verify exclusive status filters in public.catalog_products_page';
  END IF;

  EXECUTE function_definition;
END;
$migration$;
