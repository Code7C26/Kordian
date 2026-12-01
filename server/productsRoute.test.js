const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const { createCatalogPageCache } = require('./services/catalogPageCache')
const { withSupabaseRetry } = require('./services/supabaseRetry')
const { isCatalogUuid, resolveCatalogClassification } = require('./services/categoryIntegrity')
const {
  createPriceStatusQueueErrorPayload,
  createPriceStatusQueueCapacityErrorPayload,
  isPriceStatusQueueCapacityError,
} = require('./services/priceStatusQueueCapacityError')
const { classifyPriceVariation } = require('./priceNormalization')

const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8')
const paginationMigration = fs.readFileSync(
  path.join(__dirname, 'migrations', '20261108_catalog_page_only.sql'),
  'utf8',
)
const catalogPromotionFilterMigration = fs.readFileSync(
  path.join(__dirname, 'migrations', '20261130_catalog_product_promotion_filter.sql'),
  'utf8',
)
const catalogPageIndexesMigration = fs.readFileSync(
  path.join(__dirname, 'migrations', '20261201_catalog_page_indexes.sql'),
  'utf8',
)
const catalogPagePerformanceMigration = fs.readFileSync(
  path.join(__dirname, 'migrations', '20261201_catalog_page_query_performance.sql'),
  'utf8',
)

function extractRouteHandler(source, method, routePath) {
  const routeStart = source.indexOf(`app.${method}('${routePath}'`)
  assert.notEqual(routeStart, -1, `Expected GET ${routePath} route`)

  const handlerStart = source.indexOf('async (req, res) => {', routeStart)
  const bodyStart = source.indexOf('{', handlerStart)
  let depth = 0
  let quote = null
  let escaped = false

  for (let index = bodyStart; index < source.length; index += 1) {
    const character = source[index]
    if (quote) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === quote) quote = null
      continue
    }

    if (character === "'" || character === '"' || character === '`') {
      quote = character
    } else if (character === '{') {
      depth += 1
    } else if (character === '}') {
      depth -= 1
      if (depth === 0) {
        return vm.runInNewContext(`(${source.slice(handlerStart, index + 1)})`, {})
      }
    }
  }

  assert.fail(`Could not find the end of GET ${routePath} route`)
}

function createRouteHarness({ rpc } = {}) {
  const pendingImmediate = []
  const rpcCalls = []
  const scheduleCalls = []
  const handler = extractRouteHandler(serverSource, 'get', '/products')
  const context = {
    supabase: {
      rpc: async (functionName, args) => {
        rpcCalls.push({ functionName, args })
        assert.equal(functionName, 'catalog_products_page')
        if (rpc) return rpc(functionName, args)
        return {
          data: {
            data: [{ id: args.p_page * 100, name: `Página ${args.p_page}` }],
            total: 41,
            page: args.p_page,
            limit: args.p_limit,
          },
          error: null,
        }
      },
    },
    withSupabaseRetry: (operation) => withSupabaseRetry(operation, { baseDelayMs: 0 }),
    catalogPageCache: createCatalogPageCache(),
    catalogSortVersion: 'test-sort',
    priceStatusRulesVersion: 'test-rules',
    scheduleDiscoSearchResults: (search) => scheduleCalls.push(search),
    setImmediate: (callback) => pendingImmediate.push(callback),
    console,
  }
  const route = vm.runInNewContext(`(${handler.toString()})`, context)
  const createResponse = () => ({
    headers: {},
    statusCode: 200,
    set(name, value) {
      this.headers[name] = value
      return this
    },
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  })

  const normalizeJson = (value) => JSON.parse(JSON.stringify(value))
  return {
    async request(query = {}) {
      const response = createResponse()
      await route({ query }, response)
      for (const callback of pendingImmediate) callback()
      pendingImmediate.length = 0
      return response
    },
    normalizeJson,
    pendingImmediate,
    rpcCalls,
    scheduleCalls,
  }
}

function createAnalysisBatchRouteHarness({ data = [], error = null } = {}) {
  const calls = []
  const handler = extractRouteHandler(serverSource, 'get', '/analysis/products')
  const context = {
    analysisReader: {
      from(table) {
        assert.equal(table, 'product_price_status')
        return {
          select(columns) {
            assert.match(columns, /product_id/)
            return {
              in: async (column, ids) => {
                calls.push({ column, ids })
                return { data, error }
              },
            }
          },
        }
      },
    },
    serializeCurrentPriceStatus: (status) => ({ product: { id: status.product_id } }),
    console,
  }
  const route = vm.runInNewContext(`(${handler.toString()})`, context)
  return {
    calls,
    async request(productIds) {
      const response = {
        statusCode: 200,
        json(payload) {
          this.payload = payload
          return this
        },
        status(code) {
          this.statusCode = code
          return this
        },
      }
      await route({ query: { productIds } }, response)
      return response
    },
  }
}

test('public catalog search returns one RPC page and its total without an ordered ID array', async () => {
  const harness = createRouteHarness()

  const response = await harness.request({ search: 'leche', page: '1', limit: '20' })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(harness.normalizeJson(response.payload), {
    data: [{ id: 100, name: 'Página 1' }],
    total: 41,
    page: 1,
    limit: 20,
  })
  assert.equal(response.headers['X-Catalog-Cache'], 'MISS')
  assert.deepEqual(harness.scheduleCalls, [])
  assert.deepEqual(harness.pendingImmediate, [])
  assert.deepEqual(harness.rpcCalls.map((call) => call.functionName), ['catalog_products_page'])
})

test('batch current price status route validates and fetches only requested product IDs', async () => {
  const harness = createAnalysisBatchRouteHarness({
    data: [{ product_id: 12 }, { product_id: 34 }],
  })

  const response = await harness.request('12,34,12')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload)), [
    { product: { id: 12 } },
    { product: { id: 34 } },
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(harness.calls)), [
    { column: 'product_id', ids: ['12', '34'] },
  ])

  const invalidResponse = await harness.request('12,not-an-id')
  assert.equal(invalidResponse.statusCode, 400)
  assert.deepEqual(JSON.parse(JSON.stringify(harness.calls)), [
    { column: 'product_id', ids: ['12', '34'] },
  ])

  const oversizedResponse = await harness.request(Array.from({ length: 101 }, (_, index) => index + 1).join(','))
  assert.equal(oversizedResponse.statusCode, 400)
  assert.deepEqual(JSON.parse(JSON.stringify(harness.calls)), [
    { column: 'product_id', ids: ['12', '34'] },
  ])
})

test('public catalog search retries one transient Supabase RPC failure', async () => {
  let attempts = 0
  const harness = createRouteHarness({
    rpc: async (functionName, args) => {
      attempts += 1
      if (attempts === 1) {
        return { data: null, error: { message: 'Service unavailable' }, status: 503 }
      }
      return {
        data: {
          data: [{ id: args.p_page * 100, name: `Página ${args.p_page}` }],
          total: 41,
          page: args.p_page,
          limit: args.p_limit,
        },
        error: null,
      }
    },
  })

  const response = await harness.request({ search: 'leche', page: '1', limit: '20' })

  assert.equal(response.statusCode, 200)
  assert.equal(attempts, 2)
  assert.equal(response.headers['X-Catalog-Cache'], 'MISS')
})

test('catalog timeout is returned with an explicit client error code', async () => {
  const harness = createRouteHarness({
    rpc: async () => ({
      data: null,
      error: { code: '57014', message: 'canceling statement due to statement timeout' },
      status: 500,
    }),
  })

  const response = await harness.request({ category: 'some-category', page: '1', limit: '40' })

  assert.equal(response.statusCode, 504)
  assert.deepEqual(harness.normalizeJson(response.payload), {
    error: 'Catalog query exceeded the database statement timeout',
    code: 'CATALOG_QUERY_TIMEOUT',
  })
  assert.equal(harness.rpcCalls.length, 1)
})

test('product price history returns linked records for every store, including Carrefour and Mami', async () => {
  const historyRows = [
    { offer_id: 501, observed_at: '2026-10-01T00:00:00Z', cash_price: 4386.75, source: 'carrefour_sync' },
    { offer_id: 502, observed_at: '2026-10-02T00:00:00Z', cash_price: 6400, source: 'disco_sync' },
    { offer_id: 503, observed_at: '2026-10-03T00:00:00Z', cash_price: 4120, source: 'mami_import' },
  ]
  const calls = []
  const query = {
    select(columns) {
      assert.equal(columns, 'offer_id, observed_at, cash_price, source')
      return this
    },
    eq(column, value) {
      calls.push({ column, value })
      return this
    },
    not(column, operator, value) {
      calls.push({ column, operator, value })
      return this
    },
    order(column, options) {
      calls.push({ column, options })
      return this
    },
    limit(value) {
      calls.push({ limit: value })
      return Promise.resolve({ data: historyRows.slice().reverse(), error: null })
    },
  }
  const handler = extractRouteHandler(serverSource, 'get', '/products/:productId/price-history')
  const route = vm.runInNewContext(`(${handler.toString()})`, {
    analysisReader: {
      from(table) {
        assert.equal(table, 'price_history')
        return query
      },
    },
    console,
  })
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }

  await route({ params: { productId: '42' } }, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload)), historyRows.map((point) => ({
    offerId: point.offer_id,
    date: point.observed_at,
    avgPrice: point.cash_price,
    minPrice: point.cash_price,
    source: point.source,
  })))
  assert.equal(calls.find((call) => call.column === 'product_id').value, '42')
  assert.deepEqual(calls.map((call) => call.limit).filter(Boolean), [500])
})

test('product classification RPC receives the INTEGER product identifier', async () => {
  const rpcCalls = []
  const handler = extractRouteHandler(serverSource, 'put', '/products/:id/classification')
  const route = vm.runInNewContext(`(${handler.toString()})`, {
    supabaseAdmin: {
      from(table) {
        assert.equal(table, 'products')
        return {
          select(columns) {
            assert.equal(columns, 'category_id, subcategory_id')
            return {
              eq(column, value) {
                assert.equal(column, 'id')
                assert.equal(value, '42')
                return {
                  maybeSingle: async () => ({
                    data: { category_id: null, subcategory_id: null },
                    error: null,
                  }),
                }
              },
            }
          },
        }
      },
      async rpc(functionName, args) {
        rpcCalls.push({ functionName, args })
        return {
          data: { status: 'updated', product: { id: 42 } },
          error: null,
        }
      },
    },
    isCatalogUuid,
    invalidateCatalogPageCache() {},
    scheduleRelatedPriceStatusRefresh() {},
    console: { error() {} },
  })
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }

  await route(
    { params: { id: '42' }, body: { subcategory_id: '00000000-0000-0000-0000-000000000011' } },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.equal(rpcCalls.length, 1)
  assert.equal(rpcCalls[0].functionName, 'update_catalog_product_classification')
  assert.equal(rpcCalls[0].args.p_product_id, 42)
  assert.equal(typeof rpcCalls[0].args.p_product_id, 'number')
})

test('catalog endpoint preserves all active filter and ordering arguments', async () => {
  const harness = createRouteHarness()

  await harness.request({
    search: 'leche entera',
    category: '12',
    subcategory: '23',
    brand: '34',
    supermarket: 'Disco',
    status: 'OFERTA',
    sort: 'price-asc',
    maxPrice: '5000',
    favoritesOnly: 'true',
    favorites: '9,4,9',
    catalogOnly: 'true',
    page: '3',
    limit: '15',
  })

  assert.deepEqual(harness.normalizeJson(harness.rpcCalls[0].args), {
    p_search: 'leche entera',
    p_category: '12',
    p_subcategory: '23',
    p_brand: '34',
    p_supermarket: 'Disco',
    p_price_status: 'OFERTA',
    p_sort: 'price-asc',
    p_max_price: 5000,
    p_favorites_only: true,
    p_favorite_ids: [9, 4],
    p_valid_only: true,
    p_rules_version: 'test-rules',
    p_page: 3,
    p_limit: 15,
  })
  assert.deepEqual(harness.scheduleCalls, [])
})

test('sequential page requests fetch only requested pages without hydration or prefetch', async () => {
  const harness = createRouteHarness()

  const first = await harness.request({ search: 'leche', page: '1', limit: '20' })
  const second = await harness.request({ search: 'leche', page: '2', limit: '20' })

  assert.equal(first.payload.page, 1)
  assert.equal(second.payload.page, 2)
  assert.equal(second.payload.data[0].id, 200)
  assert.equal(second.payload.total, 41)
  assert.deepEqual(harness.scheduleCalls, [])
  assert.deepEqual(harness.pendingImmediate, [])
  assert.deepEqual(harness.rpcCalls.map((call) => call.args.p_page), [1, 2])
})

test('same query and page reuse cache while different filters use separate entries', async () => {
  const harness = createRouteHarness()
  const first = await harness.request({ search: 'leche', page: '1', limit: '20' })
  const repeated = await harness.request({ search: 'leche', page: '1', limit: '20' })
  const filtered = await harness.request({
    search: 'leche',
    category: '12',
    page: '1',
    limit: '20',
  })

  assert.equal(first.headers['X-Catalog-Cache'], 'MISS')
  assert.equal(repeated.headers['X-Catalog-Cache'], 'HIT')
  assert.equal(filtered.headers['X-Catalog-Cache'], 'MISS')
  assert.equal(harness.rpcCalls.length, 2)
})

test('pagination migration removes the all-results ID CTE and response field', () => {
  assert.match(paginationMigration, /catalog_products_page\(integer, integer, text/)
  assert.match(paginationMigration, /ordered_cte_start := strpos\(function_definition, 'ordered_ids AS \('\)/)
  assert.match(paginationMigration, /strpos\(function_definition, '''orderedIds'''\)/)
  assert.match(paginationMigration, /substring\(function_definition FROM page_rows_start\)/)
  assert.match(paginationMigration, /ordered_ids_field text := \$field\$[\s\S]*?'orderedIds', \(SELECT ids FROM ordered_ids\),/)
  assert.match(paginationMigration, /page_rows AS \(/)
  assert.match(paginationMigration, /'''total'', \(SELECT total FROM counted\)'/)
  assert.match(paginationMigration, /'''page'', \(SELECT page FROM params\)'/)
  assert.match(paginationMigration, /'''limit'', \(SELECT page_limit FROM params\)'/)
  assert.match(paginationMigration, /IF strpos\(function_definition, 'ordered_ids'\) > 0\s+OR strpos\(function_definition, '''orderedIds'''\) > 0 THEN/)
})

test('catalog page filter aligns promotional-name exclusions before pagination', () => {
  assert.match(catalogPromotionFilterMigration, /Function public\.catalog_products_page was not found/)
  assert.match(catalogPromotionFilterMigration, /oferta\|promo\|promoci\[oó\]n/)
  assert.match(catalogPromotionFilterMigration, /Expected catalog product-name filter was not found/)
})

test('catalog page index migration indexes taxonomy and offer lookups', () => {
  assert.match(catalogPageIndexesMigration, /ON products \(\(category_id::text\)\)/)
  assert.match(catalogPageIndexesMigration, /ON products \(\(subcategory_id::text\)\)/)
  assert.match(catalogPageIndexesMigration, /ON products \(\(brand_id::text\)\)/)
  assert.match(catalogPageIndexesMigration, /ON public\.offers\(product_id\)/)
  assert.match(catalogPageIndexesMigration, /ON public\.offers\(supermarket, product_id\)/)
})

test('catalog page migration avoids materializing all offer rows for indexed filters', () => {
  assert.match(catalogPagePerformanceMigration, /offer_rows AS NOT MATERIALIZED/)
  assert.match(catalogPagePerformanceMigration, /regexp_replace\(function_definition, old_store_lookup, new_store_lookup, 'i'\)/)
  assert.match(catalogPagePerformanceMigration, /regexp_replace\(function_definition, old_valid_lookup, new_valid_lookup, 'i'\)/)
  assert.match(catalogPagePerformanceMigration, /FROM public\.offers matching_offer/)
  assert.match(catalogPagePerformanceMigration, /JOIN public\.catalog_offer_price_summary matching_summary/)
  assert.match(catalogPagePerformanceMigration, /FROM public\.offers o[\s\S]*summary\.normalized_price > 0/)
})

test('Disco preview and selected-product import routes remain admin-protected', () => {
  assert.match(serverSource, /app\.get\('\/admin\/import\/disco\/preview', requireAdmin,/)
  assert.match(serverSource, /app\.post\('\/admin\/import\/disco', requireAdmin,/)
})

test('Disco preview route returns mocked preview and local-match results', async () => {
  const previewProduct = { sourceProductId: 'disco-preview-1', name: 'Licuadora' }
  const matchedProduct = { ...previewProduct, possibleDuplicate: false }
  const handler = extractRouteHandler(serverSource, 'get', '/admin/import/disco/preview')
  const context = {
    fetchDiscoPreviewReport: async (options) => {
      assert.deepEqual(JSON.parse(JSON.stringify(options)), { query: 'licuadora', from: 0, to: 99 })
      return { products: [previewProduct], discarded: [] }
    },
    readAllProductsForImport: async (select) => {
      assert.equal(select, 'id, name, source, source_product_id, ean')
      return { data: [], error: null }
    },
    findPreviewMatches: (products, localProducts) => {
      assert.deepEqual(localProducts, [])
      return products.map(() => matchedProduct)
    },
    console,
  }
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }
  const route = vm.runInNewContext(`(${handler.toString()})`, context)

  await route({ query: { query: 'licuadora' } }, response)

  assert.equal(response.statusCode, 200)
  assert.equal(response.payload.source, 'Disco')
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload.products)), [matchedProduct])
})

test('admin import route imports selected products using mocked database writes', async () => {
  const selectedProduct = {
    sourceProductId: 'disco-selected-1',
    name: 'Licuadora',
    brand: 'Marca',
    price: 25000,
    listPrice: 30000,
    ean: '7790000000001',
  }
  const writes = []
  const invalidations = []
  const insertResults = {
    products: { id: 101 },
    offers: { id: 202 },
  }
  const database = {
    from(table) {
      return {
        select() {
          return this
        },
        then(resolve, reject) {
          const data = table === 'categories'
            ? [{ id: 1, name: 'Electrodomésticos' }]
            : table === 'subcategories'
              ? [{ id: 2, name: 'Licuadoras', category_id: 1 }]
              : []
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        },
        insert(payload) {
          writes.push({ table, payload })
          return {
            select() {
              return this
            },
            single: async () => ({ data: insertResults[table], error: null }),
          }
        },
      }
    },
  }
  const route = vm.runInNewContext(`(${extractRouteHandler(serverSource, 'post', '/admin/import/disco').toString()})`, {
    analysisWriter: database,
    readAllRowsForImport: async (table) => ({
      data: table === 'brands' ? [{ id: 5, name: 'Marca' }] : [],
      error: null,
    }),
    readAllProductsForImport: async () => ({ data: [], error: null }),
    isValidDiscoProduct: () => true,
    buildCatalogTaxonomyExamples: () => [],
    getRegularListPrice: (item, cashPrice) => item.listPrice > cashPrice ? item.listPrice : null,
    getDiscoProductClassification: () => ({
      proposedCategory: 'Electrodomésticos',
      proposedSubcategory: 'Licuadoras',
    }),
    suggestCatalogMapping: () => ({
      status: 'determined',
      category: 'Electrodomésticos',
      subcategory: 'Licuadoras',
    }),
    normalizeBrandName: (name) => String(name || '').trim().toLowerCase(),
    findCrossSourceProductMatch: () => null,
    buildDiscoProductTaxonomyFields: () => ({}),
    resolveCatalogClassification,
    recordPriceHistory: async (entry) => {
      assert.equal(entry.source, 'disco_import')
      return 303
    },
    assertCatalogWriteAllowed() {},
    createPriceStatusQueueErrorPayload,
    createPriceStatusQueueCapacityErrorPayload,
    isPriceStatusQueueCapacityError,
    sameMoneyValue: (first, second) => Number(first) === Number(second),
    invalidateCatalogPageCache: () => invalidations.push('catalog'),
    console,
  })
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }

  await route({ body: { products: [selectedProduct] } }, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload.imported)), [
    { productId: 101, sourceProductId: 'disco-selected-1' },
  ])
  assert.deepEqual(writes.map((write) => write.table), ['products', 'offers'])
  assert.equal(writes[1].payload.list_price, 30000)
  assert.deepEqual(invalidations, ['catalog'])
})

test('admin Disco import updates only the regular price without adding price history', async () => {
  const updates = []
  const history = []
  const existingProduct = {
    id: 101,
    source: 'disco',
    source_product_id: 'disco-selected-1',
    offers: [{
      id: 202,
      supermarket: 'Disco',
      cash_price: 25000,
      list_price: null,
    }],
  }
  const database = {
    from(table) {
      if (table === 'offers') {
        return {
          update(payload) {
            return {
              eq: async (column, value) => {
                updates.push({ payload, column, value })
                return { error: null }
              },
            }
          },
        }
      }
      return {
        select() {
          return this
        },
        then(resolve, reject) {
          const data = table === 'categories'
            ? [{ id: 1, name: 'Electrodomésticos' }]
            : [{ id: 2, name: 'Licuadoras', category_id: 1 }]
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        },
      }
    },
  }
  const route = vm.runInNewContext(`(${extractRouteHandler(serverSource, 'post', '/admin/import/disco').toString()})`, {
    analysisWriter: database,
    readAllRowsForImport: async (table) => ({
      data: table === 'brands' ? [{ id: 5, name: 'Marca' }] : [],
      error: null,
    }),
    readAllProductsForImport: async () => ({ data: [existingProduct], error: null }),
    isValidDiscoProduct: () => true,
    buildCatalogTaxonomyExamples: () => [],
    getRegularListPrice: (item, cashPrice) => item.listPrice > cashPrice ? item.listPrice : null,
    getDiscoProductClassification: () => ({
      proposedCategory: 'Electrodomésticos',
      proposedSubcategory: 'Licuadoras',
    }),
    normalizeBrandName: (name) => String(name || '').trim().toLowerCase(),
    findCrossSourceProductMatch: () => null,
    buildDiscoProductTaxonomyFields: () => ({}),
    resolveCatalogClassification,
    getPriceChangeReviewResult: () => null,
    recordPriceHistory: async (entry) => history.push(entry),
    assertCatalogWriteAllowed() {},
    createPriceStatusQueueErrorPayload,
    createPriceStatusQueueCapacityErrorPayload,
    isPriceStatusQueueCapacityError,
    sameMoneyValue: (first, second) => Number(first) === Number(second),
    invalidateCatalogPageCache() {},
    invalidateAnalysisCache() {},
    console,
  })
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }

  await route({
    body: {
      products: [{
        sourceProductId: 'disco-selected-1',
        name: 'Licuadora',
        price: 25000,
        listPrice: 30000,
      }],
    },
  }, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [{
    payload: { cash_price: 25000, list_price: 30000 },
    column: 'id',
    value: 202,
  }])
  assert.equal(history.length, 0)
  assert.equal(response.payload.updated.length, 1)
})

test('admin Disco import quarantines an extreme price change without writes', async () => {
  const selectedProduct = {
    sourceProductId: 'disco-existing-1',
    name: 'Yogur',
    price: 10000,
    ean: '7790000000002',
  }
  const existingProduct = {
    id: 101,
    source: 'disco',
    source_product_id: selectedProduct.sourceProductId,
    ean: selectedProduct.ean,
    offers: [{ id: 202, supermarket: 'Disco', cash_price: 100 }],
  }
  const writes = []
  const database = {
    from(table) {
      return {
        select() {
          return this
        },
        then(resolve, reject) {
          return Promise.resolve({
            data: table === 'categories'
              ? [{ id: 1, name: 'Almacén' }]
              : [{ id: 2, name: 'Yogures', category_id: 1 }],
            error: null,
          }).then(resolve, reject)
        },
        update(payload) {
          writes.push({ table, payload })
          return { eq: async () => ({ error: null }) }
        },
        insert(payload) {
          writes.push({ table, payload })
          return { select() { return this }, single: async () => ({ data: { id: 303 }, error: null }) }
        },
      }
    },
  }
  const route = vm.runInNewContext(
    `(${extractRouteHandler(serverSource, 'post', '/admin/import/disco').toString()})`,
    {
      analysisWriter: database,
      readAllRowsForImport: async () => ({ data: [], error: null }),
      readAllProductsForImport: async () => ({ data: [existingProduct], error: null }),
      isValidDiscoProduct: () => true,
      buildCatalogTaxonomyExamples: () => [],
      getDiscoProductClassification: () => ({
        proposedCategory: 'Almacén',
        proposedSubcategory: 'Yogures',
      }),
      suggestCatalogMapping: () => ({ status: 'determined', category: 'Almacén', subcategory: 'Yogures' }),
      normalizeBrandName: (name) => String(name || '').trim().toLowerCase(),
      findCrossSourceProductMatch: () => null,
      buildDiscoProductTaxonomyFields: () => ({}),
      resolveCatalogClassification,
      classifyPriceVariation,
      getPriceChangeReviewResult(currentPrice, offers = []) {
        for (const offer of offers) {
          const assessment = classifyPriceVariation(offer.cash_price, currentPrice)
          if (assessment.status === 'requires_review') {
            return { ...assessment, referenceOfferId: offer.id ?? null }
          }
        }
        return null
      },
      recordPriceHistory: async () => assert.fail('Price history must not be written'),
      assertCatalogWriteAllowed() {},
      createPriceStatusQueueErrorPayload: () => null,
      isPriceStatusQueueError: () => false,
      createPriceStatusQueueCapacityErrorPayload,
      isPriceStatusQueueCapacityError,
      sameMoneyValue: (first, second) => Number(first) === Number(second),
      invalidateCatalogPageCache() {},
      invalidateAnalysisCache() {},
      console,
    },
  )
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }

  await route({ body: { products: [selectedProduct] } }, response)

  assert.equal(response.statusCode, 200)
  assert.equal(response.payload.skipped[0].priceReview.reason, 'scale_change_x100')
  assert.deepEqual(writes, [])
})

test('admin Mami import updates its regular price without adding price history', async () => {
  const updates = []
  const history = []
  const invalidations = []
  let historyError = null
  const existingProduct = {
    id: 101,
    source: 'mami',
    source_product_id: 'mami-selected-1',
    offers: [{
      id: 202,
      supermarket: 'Mami',
      cash_price: 25000,
      list_price: null,
    }],
  }
  const database = {
    from(table) {
      if (table === 'offers') {
        return {
          update(payload) {
            return {
              eq: async (column, value) => {
                updates.push({ payload, column, value })
                return { error: null }
              },
            }
          },
        }
      }
      return {
        select() {
          return this
        },
        insert() {
          return Promise.resolve({ error: null })
        },
        then(resolve, reject) {
          const data = table === 'categories'
            ? [{ id: 1, name: 'Almacén' }]
            : [{ id: 2, name: 'Yogur', category_id: 1 }]
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        },
      }
    },
  }
  const route = vm.runInNewContext(`(${extractRouteHandler(serverSource, 'post', '/admin/import/mami/execute').toString()})`, {
    analysisWriter: database,
    readAllRowsForImport: async (table) => ({
      data: table === 'brands' ? [{ id: 5, name: 'Marca' }] : [],
      error: null,
    }),
    readAllProductsForImport: async () => ({ data: [existingProduct], error: null }),
    isValidMamiProduct: () => true,
    getMamiInvalidReason: () => null,
    suggestCatalogMapping: () => ({
      status: 'determined',
      category: 'Almacén',
      subcategory: 'Yogur',
      confidence: 'high',
    }),
    findCrossSourceProductMatch: () => null,
    normalizeBrandName: (name) => String(name || '').trim().toLowerCase(),
    getRegularListPrice: (item, cashPrice) => item.listPrice > cashPrice ? item.listPrice : null,
    resolveCatalogClassification,
    getPriceChangeReviewResult: () => null,
    sameMoneyValue: (first, second) => Number(first) === Number(second),
    assertCatalogWriteAllowed() {},
    recordPriceHistory: async (entry) => {
      if (historyError) throw historyError
      history.push(entry)
    },
    createPriceStatusQueueErrorPayload,
    isPriceStatusQueueError: () => false,
    invalidateCatalogPageCache: () => invalidations.push('catalog'),
    invalidateAnalysisCache: () => invalidations.push('analysis'),
    console,
  })
  const response = {
    statusCode: 200,
    json(payload) {
      this.payload = payload
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }

  await route({
    admin: 'admin',
    body: {
      products: [{
        sourceProductId: 'mami-selected-1',
        name: 'Yogur',
        brand: 'Marca',
        price: 25000,
        listPrice: 30000,
      }],
    },
  }, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [{
    payload: { cash_price: 25000, list_price: 30000 },
    column: 'id',
    value: 202,
  }])
  assert.equal(history.length, 0)
  assert.equal(response.payload.updated.length, 1)
  assert.deepEqual(invalidations, ['catalog'])

  historyError = new Error('price history insert failed')
  await route({
    admin: 'admin',
    body: {
      products: [{
        sourceProductId: 'mami-selected-1',
        name: 'Yogur',
        brand: 'Marca',
        price: 26000,
        listPrice: 30000,
      }],
    },
  }, response)

  assert.equal(response.statusCode, 500)
  assert.equal(response.payload.rolledBack, true)
  assert.deepEqual(JSON.parse(JSON.stringify(updates.slice(-2))), [
    { payload: { cash_price: 26000, list_price: 30000 }, column: 'id', value: 202 },
    { payload: { cash_price: 25000, list_price: 30000 }, column: 'id', value: 202 },
  ])
  assert.equal(history.length, 0)
})
