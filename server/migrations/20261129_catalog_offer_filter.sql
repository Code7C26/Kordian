DO $migration$
DECLARE
  function_oid regprocedure;
  function_definition text;
  pending_filter_pattern text := 'NOT[[:space:]]+price_status_pending[[:space:]]+AND[[:space:]]*\(';
  valid_offer_pattern text := 'bool_or[[:space:]]*\([[:space:]]*offer\.id[[:space:]]+IS[[:space:]]+NOT[[:space:]]+NULL[[:space:]]*\)[[:space:]]+AS[[:space:]]+has_valid_offer,';
  offer_status_pattern text := 'visible_status[[:space:]]*=[[:space:]]*''OFERTA''';
  discounted_offer_status text := '(visible_status = ''OFERTA'' OR has_discounted_offer)';
  discounted_offer_status_pattern text := 'visible_status[[:space:]]*=[[:space:]]*''OFERTA''[[:space:]]+OR[[:space:]]+has_discounted_offer';
  valid_offer_aggregate text := $aggregate$
bool_or(offer.id IS NOT NULL) AS has_valid_offer,
    coalesce(bool_or(
      offer.normalized_price > 0
      AND coalesce((offer.offer_data ->> 'list_price')::numeric, 0) > offer.normalized_price
    ), false) AS has_discounted_offer,
$aggregate$;
BEGIN
  function_oid := to_regprocedure(
    'public.catalog_products_page(integer, integer, text, text, text, text, text, text, numeric, boolean, bigint[], text, text, boolean)'
  );
  IF function_oid IS NULL THEN
    RAISE EXCEPTION 'Function public.catalog_products_page was not found';
  END IF;

  SELECT pg_get_functiondef(function_oid) INTO function_definition;

  function_definition := regexp_replace(function_definition, pending_filter_pattern, '', 'gi');

  IF function_definition !~* 'AS[[:space:]]+has_discounted_offer' THEN
    IF function_definition !~* valid_offer_pattern THEN
      RAISE EXCEPTION 'Could not locate valid-offer aggregate in public.catalog_products_page';
    END IF;
    function_definition := regexp_replace(function_definition, valid_offer_pattern, valid_offer_aggregate, 'i');
  END IF;

  IF function_definition !~* discounted_offer_status_pattern THEN
    IF function_definition !~* offer_status_pattern THEN
      RAISE EXCEPTION 'Could not locate offer status filter in public.catalog_products_page';
    END IF;
    function_definition := regexp_replace(function_definition, offer_status_pattern, discounted_offer_status, 'i');
  END IF;

  IF function_definition ~* pending_filter_pattern
    OR function_definition !~* 'AS[[:space:]]+has_discounted_offer'
    OR function_definition !~* discounted_offer_status_pattern THEN
    RAISE EXCEPTION 'Could not verify offer status filter updates in public.catalog_products_page';
  END IF;

  EXECUTE function_definition;
END;
$migration$;
