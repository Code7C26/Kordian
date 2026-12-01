const assert = require('node:assert/strict')
const { test } = require('node:test')
const { analyzeProduct, filterKnownPriceScaleArtifacts } = require('./priceAnalysisService')

test('duplicate offers from one supermarket do not count as independent market evidence', async () => {
  const product = {
    id: 1,
    name: 'Producto de prueba 500 ml',
    source: 'Tienda A',
    offers: [
      { id: 1, supermarket: 'Tienda A', cash_price: 900 },
      { id: 2, supermarket: 'Tienda A', cash_price: 1000 },
    ],
  }

  const result = await analyzeProduct(product, [product], [], 'Alimentos')

  assert.equal(result.dataQuality.supermarkets, 1)
  assert.equal(result.classification, 'PRECIO_NORMAL')
})

test('hidden offers do not contribute to current price analysis', async () => {
  const product = {
    id: 2,
    name: 'Bebida de soja 1 L',
    source: 'disco',
    offers: [
      { id: 1, supermarket: 'Disco', cash_price: 3650, is_catalog_visible: false },
      { id: 2, supermarket: 'Disco', cash_price: 1500, is_catalog_visible: true },
    ],
  }

  const result = await analyzeProduct(product, [product], [], 'Alimentos')

  assert.equal(result.indicators.currentPrice, 1500)
  assert.equal(result.indicators.market.minimum, 1500)
})

test('classifies the source-store price and uses only its history while retaining cross-store market evidence', async () => {
  const product = {
    id: 20,
    name: 'Producto de prueba 500 ml',
    source: 'disco',
    offers: [
      { id: 'disco-offer', supermarket: 'Disco', cash_price: 1500 },
      { id: 'mami-offer', supermarket: 'Mami', cash_price: 1000 },
    ],
  }
  const history = [
    { offer_id: 'disco-offer', cash_price: 1000, observed_at: new Date(Date.now() - 60 * 86400000).toISOString() },
    { offer_id: 'disco-offer', cash_price: 1200, observed_at: new Date(Date.now() - 30 * 86400000).toISOString() },
    { offer_id: 'mami-offer', cash_price: 500, observed_at: new Date(Date.now() - 60 * 86400000).toISOString() },
    { offer_id: 'mami-offer', cash_price: 800, observed_at: new Date(Date.now() - 30 * 86400000).toISOString() },
  ]

  const result = await analyzeProduct(product, [product], history, 'Alimentos')

  assert.equal(result.indicators.currentPrice, 1500)
  assert.equal(result.indicators.market.minimum, 1000)
  assert.ok(result.indicators.signals.some(({ id }) => id === 'market_high'))
  assert.deepEqual(result.priceHistory.map(({ offerId }) => offerId), ['disco-offer', 'disco-offer'])
  assert.equal(result.dataQuality.historyPoints, 2)
})

test('does not classify a different store when the source-store offer is missing', async () => {
  const product = {
    id: 21,
    name: 'Producto de prueba 500 ml',
    source: 'disco',
    offers: [{ id: 'mami-offer', supermarket: 'Mami', cash_price: 1000 }],
  }

  await assert.rejects(
    analyzeProduct(product, [product], [], 'Alimentos'),
    { code: 'PRICE_STATUS_ORIGIN_OFFER_MISSING' },
  )
})

test('classifies a source-store promotion using its current list price', async () => {
  const product = {
    id: 22,
    name: 'Producto con descuento',
    source: 'carrefour',
    offers: [{ id: 'carrefour-offer', supermarket: 'Carrefour', cash_price: 900, list_price: 1100 }],
  }

  const history = [{
    offer_id: 'carrefour-offer',
    cash_price: 1100,
    observed_at: new Date(Date.now() - 10 * 86400000).toISOString(),
  }]
  const result = await analyzeProduct(product, [product], history, 'Alimentos')

  assert.equal(result.classification, 'OFERTA')
  assert.ok(result.indicators.signals.some(({ id }) => id === 'verified_promotion'))
})

test('unverified product peers do not support an atypical price diagnosis', async () => {
  const products = [
    { id: 1, name: 'Sopapa Novica Turbo Cocina 500ml', category_id: 'home', subcategory_id: 'cleaning', offers: [{ id: 'target', supermarket: 'Disco', cash_price: 3000 }] },
    ...[2, 3, 4].map((id) => ({
      id,
      name: `Producto de limpieza ${id} 500ml`,
      category_id: 'home',
      subcategory_id: 'cleaning',
      offers: [{ id: `peer-${id}`, supermarket: 'Disco', cash_price: 1000 }],
    })),
  ]
  const now = Date.now()
  const history = [90, 1].map((days, index) => ({
    offer_id: 'target',
    cash_price: 1000 + (index * 100),
    observed_at: new Date(now - (days * 24 * 60 * 60 * 1000)).toISOString(),
  }))

  const [comparables, analysis, status] = await Promise.all([
    import('../../src/utils/comparableProducts.js'),
    import('../../src/utils/priceAnalysis.js'),
    import('../../src/utils/priceStatus.js'),
  ])
  const classifications = new Map(products.map((product) => [String(product.id), { type: 'Producto' }]))
  const productIndex = comparables.createComparableProductIndex(products, classifications)
  const result = await analyzeProduct(products[0], products, history, 'Limpieza', {
    comparables,
    analysis,
    status,
    classifications,
    productIndex,
  })

  assert.equal(result.references.referenceGroup, 'product_peers')
  assert.equal(result.references.references.length, 3)
  assert.equal(result.dataQuality.comparables, 0)
  assert.equal(result.indicators.signals.some(({ id }) => id === 'peer_high'), false)
  assert.equal(result.classification, 'PRECIO_NORMAL')
})

test('verified same-product references remain usable as price evidence', async () => {
  const products = [
    { id: 1, name: 'Producto 500ml', category_id: 'home', subcategory_id: 'cleaning', comparable_group_id: 'same-product', offers: [{ id: 'target', supermarket: 'Disco', cash_price: 3000 }] },
    ...[2, 3, 4].map((id) => ({
      id,
      name: `Producto ${id} 500ml`,
      category_id: 'home',
      subcategory_id: 'cleaning',
      comparable_group_id: 'same-product',
      offers: [{ id: `peer-${id}`, supermarket: 'Disco', cash_price: 1000 }],
    })),
  ]
  const [comparables, analysis, status] = await Promise.all([
    import('../../src/utils/comparableProducts.js'),
    import('../../src/utils/priceAnalysis.js'),
    import('../../src/utils/priceStatus.js'),
  ])
  const classifications = new Map(products.map((product) => [String(product.id), { type: 'Producto' }]))
  const productIndex = comparables.createComparableProductIndex(products, classifications)
  const result = await analyzeProduct(products[0], products, [], 'Limpieza', {
    comparables,
    analysis,
    status,
    classifications,
    productIndex,
  })

  assert.equal(result.dataQuality.comparables, 3)
  assert.ok(result.indicators.signals.some(({ id }) => id === 'peer_high'))
})

test('excludes known 100x Disco scale artifacts from current-price analysis history', () => {
  const product = {
    offers: [{ id: 'disco-offer', supermarket: 'Disco', cash_price: 8613 }],
  }
  const history = [
    { offer_id: 'disco-offer', cash_price: 8613 },
    { offer_id: 'disco-offer', cash_price: 861300 },
    { offer_id: 'other-offer', cash_price: 861300 },
  ]

  assert.deepEqual(filterKnownPriceScaleArtifacts(history, product), [history[0], history[2]])
})

test('excludes Disco history artifacts with moderate drift while retaining ordinary prices', () => {
  const product = {
    source: 'disco',
    offers: [{ id: 'disco-offer', supermarket: 'Disco', cash_price: 1050 }],
  }
  const history = [
    { offer_id: 'disco-offer', cash_price: 95000, source: 'disco_public_search' },
    { offer_id: 'disco-offer', cash_price: 1050, source: 'disco_sync' },
    { offer_id: 'disco-offer', cash_price: 80000, source: 'disco_public_search' },
  ]

  assert.deepEqual(filterKnownPriceScaleArtifacts(history, product), [history[1], history[2]])
})

test('hidden offers do not hide historical scale artifacts', () => {
  const product = {
    source: 'disco',
    offers: [{ id: 'hidden', supermarket: 'Disco', cash_price: 950, is_catalog_visible: false }],
  }
  const history = [{ offer_id: 'hidden', cash_price: 95000 }]

  assert.deepEqual(filterKnownPriceScaleArtifacts(history, product), history)
})

test('excludes price token normalization records from analysis history', () => {
  const product = {
    offers: [{ id: 'disco-offer', supermarket: 'Disco', cash_price: 1100 }],
  }
  const history = [
    { offer_id: 'disco-offer', cash_price: 1100, source: 'disco_public_search' },
    { offer_id: 'disco-offer', cash_price: 110000, source: 'price_token_normalization' },
  ]

  assert.deepEqual(filterKnownPriceScaleArtifacts(history, product), [history[0]])
})

test('excludes normalization records even when there is no current offer price', () => {
  const history = [
    { offer_id: 'disco-offer', cash_price: 1100, source: 'disco_public_search' },
    { offer_id: 'disco-offer', cash_price: 110000, source: 'price_token_normalization' },
  ]

  assert.deepEqual(filterKnownPriceScaleArtifacts(history, { offers: [] }), [history[0]])
})

test('keeps ordinary historical price changes', () => {
  const product = {
    offers: [{ id: 'disco-offer', supermarket: 'Disco', cash_price: 9000 }],
  }
  const history = [
    { offer_id: 'disco-offer', cash_price: 8613 },
    { offer_id: 'disco-offer', cash_price: 9000 },
  ]

  assert.deepEqual(filterKnownPriceScaleArtifacts(history, product), history)
})

test('does not rescale low Mami prices without source evidence', () => {
  const product = {
    source: 'mami',
    offers: [{ id: 'mami-offer', supermarket: 'Mami', cash_price: 3.49 }],
  }
  const history = [{ offer_id: 'mami-offer', cash_price: 3.49 }]

  assert.equal(filterKnownPriceScaleArtifacts(history, product).length, 1)
  assert.equal(require('../priceNormalization').normalizeDiscoStoredPrice(product.offers[0].cash_price, product.source), 3.49)
})
