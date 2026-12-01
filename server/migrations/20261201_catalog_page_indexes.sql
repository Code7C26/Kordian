BEGIN;

CREATE INDEX IF NOT EXISTS catalog_products_category_id_text_idx
  ON products ((category_id::text));

CREATE INDEX IF NOT EXISTS catalog_products_subcategory_id_text_idx
  ON products ((subcategory_id::text));

CREATE INDEX IF NOT EXISTS catalog_products_brand_id_text_idx
  ON products ((brand_id::text));

CREATE INDEX IF NOT EXISTS catalog_offers_product_idx
  ON public.offers(product_id);

CREATE INDEX IF NOT EXISTS catalog_offers_store_product_idx
  ON public.offers(supermarket, product_id);

COMMIT;
