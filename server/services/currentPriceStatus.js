const crypto = require('node:crypto')

const PRICE_STATUS_RULES_VERSION = '2026-12-01-v12'
const PRICE_STATUS_BATCH_SIZE = 100
const PRICE_STATUS_REFRESH_RETRY_DELAY_MS = 60 * 1000

function hasCompletePriceStatusDetails(status) {
  const details = status?.analysis_details
  const quality = status?.data_quality
  const indicators = details?.indicators
  const references = details?.references
  const hasCount = (value) => value !== null
    && value !== undefined
    && value !== ''
    && Number.isFinite(Number(value))
  return Boolean(
    indicators
      && typeof indicators === 'object'
      && Object.hasOwn(indicators, 'percentageVariation')
      && Object.hasOwn(indicators, 'inflationDeviation')
      && Array.isArray(indicators.signals)
      && Array.isArray(references?.references)
      && Array.isArray(details.priceHistory)
      && Array.isArray(details.pricePeriods)
      && hasCount(quality?.historyPoints)
      && hasCount(quality?.supermarkets)
      && hasCount(quality?.comparables)
      && typeof quality?.quality === 'string'
  )
}

function isPersistablePriceStatusRow(status) {
  return Boolean(
    status
    && /^[1-9]\d*$/.test(String(status.product_id || ''))
    && typeof status.classification === 'string'
    && status.classification
    && typeof status.rules_version === 'string'
    && status.rules_version
    && typeof status.price_fingerprint === 'string'
    && status.price_fingerprint
    && hasCompletePriceStatusDetails(status)
  )
}

function buildPriceFingerprint(product, references = {}, analysis = {}) {
  const rawOffers = (product?.offers || [])
    .filter((offer) => offer.is_catalog_visible !== false)
    .map((offer, index) => ({
      offer_id: String(offer.id ?? `${offer.supermarket || ''}:${index}`),
      cash_price: Number(offer.cash_price ?? offer.cashPrice),
      previous_price: Number(offer.previous_price) || 0,
      supermarket: String(offer.supermarket || ''),
    }))
    .filter((offer) => Number.isFinite(offer.cash_price) && offer.cash_price > 0)
    .sort((first, second) => first.offer_id.localeCompare(second.offer_id))
  const source = String(product?.source || '').trim().toLowerCase()
  const fingerprintOffers = (product?.offers || [])
    .filter((offer) => offer.is_catalog_visible !== false
      && offer.id !== null
      && offer.id !== undefined)
    .map((offer) => {
      const cashPrice = Number(offer.cash_price ?? offer.cashPrice)
      const catalogPrice = ['disco', 'mami'].includes(source) && cashPrice < 100
        ? Math.round(cashPrice * 10000) / 100
        : cashPrice
      return { offer_id: String(offer.id), cash_price: catalogPrice }
    })
    .filter((offer) => Number.isFinite(offer.cash_price) && offer.cash_price > 0)
    .sort((first, second) => first.offer_id.localeCompare(second.offer_id))
  const comparableReferences = (references.references || [])
    .map((reference) => ({
      product_id: String(reference.id),
      price: Number(reference.price) || 0,
      unit_price: Number(reference.unitPrice) || 0,
      level: reference.level || references.level || '',
    }))
    .sort((first, second) => first.product_id.localeCompare(second.product_id))
  const history = (analysis.priceHistory || [])
    .map((point) => ({
      offer_id: String(point.offerId || ''),
      observed_at: point.date || '',
      price: Number(point.avgPrice) || 0,
    }))
    .sort((first, second) => first.observed_at.localeCompare(second.observed_at)
      || first.offer_id.localeCompare(second.offer_id))
  const inputs = JSON.stringify({
    rules_version: PRICE_STATUS_RULES_VERSION,
    product_name: String(product?.name || ''),
    brand_id: String(product?.brand_id || ''),
    brand_name: String(product?.brands?.name || ''),
    category_id: String(product?.category_id || ''),
    category_name: String(product?.categories?.name || ''),
    subcategory_id: String(product?.subcategory_id || ''),
    subcategory_name: String(product?.subcategories?.name || ''),
    source: String(product?.source || ''),
    offers: rawOffers,
    comparableReferences,
    referencePrice: Number(references.referencePrice) || 0,
    history,
    classification: analysis.classification || '',
    score: Number(analysis.score) || 0,
    offerScore: Number(analysis.offerScore) || 0,
    confidence: analysis.confidence || '',
    confidencePercentage: Number(analysis.confidencePercentage) || 0,
    indicators: analysis.indicators || {},
    dataQuality: analysis.dataQuality || {},
    taxonomy: analysis.taxonomy || null,
  })
  return JSON.stringify({
    rules_version: PRICE_STATUS_RULES_VERSION,
    offers: fingerprintOffers,
    analysis_fingerprint: crypto.createHash('sha256').update(inputs).digest('hex'),
  })
}

function buildCurrentPriceStatusRows(analyses, analyzedAt = new Date().toISOString()) {
  return (analyses || []).flatMap((analysis) => {
    const productId = analysis?.product?.id
    if (productId === null || productId === undefined || !analysis?.classification) return []
    const comparableProductIds = [...new Set([
      String(productId),
      ...(analysis.references?.references || [])
        .map((reference) => reference.id)
        .filter((id) => id !== null && id !== undefined)
        .map(String),
    ])]
    const timestamp = analysis.analyzedAt || analyzedAt
    return [{
      product_id: String(productId),
      classification: analysis.classification,
      anomaly_score: Number(analysis.score) || 0,
      offer_score: Number(analysis.offerScore) || 0,
      confidence: analysis.confidence || 'baja',
      confidence_percentage: Number(analysis.confidencePercentage) || 0,
      data_quality: analysis.dataQuality || {},
      rules_version: PRICE_STATUS_RULES_VERSION,
      price_fingerprint: buildPriceFingerprint(analysis.product, analysis.references, analysis),
      comparable_product_ids: comparableProductIds,
      analysis_details: {
        indicators: analysis.indicators || {},
        references: analysis.references || { references: [] },
        priceHistory: analysis.priceHistory || [],
        pricePeriods: analysis.pricePeriods || [],
        populatedPeriods: analysis.populatedPeriods || 0,
        evolutionAvailable: Boolean(analysis.evolutionAvailable),
        taxonomy: analysis.taxonomy || null,
      },
      analyzed_at: timestamp,
      updated_at: timestamp,
    }]
  })
}

async function saveCurrentPriceStatuses(database, analyses) {
  const rows = buildCurrentPriceStatusRows(analyses)
  if (!rows.length) return 0
  const { data, error: selectError } = await database
    .from('product_price_status')
    .select('product_id, price_fingerprint, rules_version, analysis_details, data_quality')
    .in('product_id', rows.map((row) => row.product_id))
  if (selectError) throw selectError

  const existing = new Map((data || []).map((row) => [
    String(row.product_id),
    {
      fingerprint: row.price_fingerprint,
      rulesVersion: row.rules_version,
      analysis_details: row.analysis_details,
      data_quality: row.data_quality,
    },
  ]))
  const changedRows = rows.filter((row) => {
    const status = existing.get(row.product_id)
    return status?.fingerprint !== row.price_fingerprint
      || status?.rulesVersion !== row.rules_version
      || !hasCompletePriceStatusDetails(status)
  })
  if (!changedRows.length) return 0
  const { error } = await database.from('product_price_status').upsert(changedRows, { onConflict: 'product_id' })
  if (error) throw error
  return changedRows.length
}

function createPriceStatusRefreshQueue({
  refreshBatch,
  batchSize = PRICE_STATUS_BATCH_SIZE,
  retryDelayMs = PRICE_STATUS_REFRESH_RETRY_DELAY_MS,
  logger = console,
}) {
  const pending = new Set()
  let running = false
  let retryTimer = null

  function scheduleRetry() {
    if (retryTimer || !pending.size) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      void processQueue()
    }, retryDelayMs)
    if (typeof retryTimer.unref === 'function') retryTimer.unref()
  }

  async function processQueue() {
    if (running) return
    running = true
    const retryIds = []
    try {
      while (pending.size) {
        const ids = [...pending].slice(0, batchSize)
        ids.forEach((id) => pending.delete(id))
        try {
          await refreshBatch(ids)
        } catch (error) {
          retryIds.push(...ids)
          logger.error(`Unable to refresh current price statuses for ${ids.length} products`, error)
        }
      }
    } finally {
      retryIds.forEach((id) => pending.add(id))
      running = false
      scheduleRetry()
    }
  }

  return {
    enqueue(ids) {
      for (const id of ids || []) {
        if (id !== null && id !== undefined && String(id).trim()) pending.add(String(id))
      }
      if (!retryTimer) void processQueue()
    },
  }
}

async function analyzePriceStatusBatchWithOriginOfferIsolation(analyzer, productIds) {
  if (!analyzer || typeof analyzer.analyzeProductIds !== 'function') {
    throw new TypeError('analyzer.analyzeProductIds must be a function')
  }
  if (!Array.isArray(productIds)) {
    throw new TypeError('productIds must be an array')
  }

  const unavailableProductIds = new Set()
  async function analyzeBatch(ids) {
    if (!ids.length) return []
    try {
      const analyses = await analyzer.analyzeProductIds(ids)
      if (!Array.isArray(analyses)) {
        throw new TypeError('analyzeProductIds must return an array')
      }
      return analyses
    } catch (error) {
      if (error?.code !== 'PRICE_STATUS_ORIGIN_OFFER_MISSING') throw error
      if (ids.length === 1) {
        unavailableProductIds.add(String(ids[0]))
        return []
      }

      const midpoint = Math.ceil(ids.length / 2)
      const [first, second] = await Promise.all([
        analyzeBatch(ids.slice(0, midpoint)),
        analyzeBatch(ids.slice(midpoint)),
      ])
      return first.concat(second)
    }
  }

  const analyses = await analyzeBatch(productIds)
  return { analyses, unavailableProductIds: [...unavailableProductIds] }
}

// A full details check downloads analysis_details for every product. Keep it
// optional for startup scans; enable it after changing the details schema.
async function enqueueIncompletePriceStatuses(
  database,
  queue,
  batchSize = PRICE_STATUS_BATCH_SIZE,
  { checkDetails = true } = {},
) {
  const statusColumns = checkDetails
    ? 'product_id, rules_version, analysis_details, data_quality'
    : 'product_id, rules_version'
  for (let offset = 0; ; offset += batchSize) {
    const { data: products, error: productsError } = await database
      .from('products')
      .select('id')
      .order('id', { ascending: true })
      .range(offset, offset + batchSize - 1)
    if (productsError) throw productsError
    const productIds = (products || []).map((product) => product.id)
    if (!productIds.length) break
    const { data: statuses, error: statusesError } = await database
      .from('product_price_status')
      .select(statusColumns)
      .in('product_id', productIds)
    if (statusesError) throw statusesError
    const currentIds = new Set((statuses || [])
      .filter((status) => status.rules_version === PRICE_STATUS_RULES_VERSION
        && (!checkDetails || hasCompletePriceStatusDetails(status)))
      .map((status) => String(status.product_id)))
    await queue.enqueue(productIds.filter((id) => !currentIds.has(String(id))))
    if (productIds.length < batchSize) break
  }

  for (let offset = 0; ; offset += batchSize) {
    const { data: statuses, error } = await database
      .from('product_price_status')
      .select('product_id')
      .neq('rules_version', PRICE_STATUS_RULES_VERSION)
      .order('product_id', { ascending: true })
      .range(offset, offset + batchSize - 1)
    if (error) throw error
    const ids = (statuses || []).map((status) => status.product_id)
    await queue.enqueue(ids)
    if (ids.length < batchSize) break
  }
}

async function enqueuePendingPriceScaleArtifactStatuses(
  database,
  queue,
  batchSize = PRICE_STATUS_BATCH_SIZE,
  { checkDetails = true } = {},
) {
  const productIds = new Set()
  for (let offset = 0; ; offset += batchSize) {
    const { data: reviews, error } = await database
      .from('price_history_scale_artifact_reviews')
      .select('product_id')
      .eq('decision', 'pending')
      .order('product_id', { ascending: true })
      .range(offset, offset + batchSize - 1)
    if (error) throw error

    for (const review of reviews || []) {
      const productId = String(review.product_id ?? '')
      if (!/^[1-9]\d*$/.test(productId) || !Number.isSafeInteger(Number(productId))) {
        throw new TypeError(`Invalid product ID in pending price scale review: ${productId}`)
      }
      productIds.add(productId)
    }
    if (!reviews || reviews.length < batchSize) break
  }

  const ids = [...productIds]
  const statusColumns = checkDetails
    ? 'product_id, rules_version, analysis_details, data_quality'
    : 'product_id, rules_version'
  let queued = 0
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const batch = ids.slice(offset, offset + batchSize)
    const { data: statuses, error } = await database
      .from('product_price_status')
      .select(statusColumns)
      .in('product_id', batch)
    if (error) throw error

    const currentIds = new Set((statuses || [])
      .filter((status) => status.rules_version === PRICE_STATUS_RULES_VERSION
        && (!checkDetails || hasCompletePriceStatusDetails(status)))
      .map((status) => String(status.product_id)))
    const staleIds = batch.filter((productId) => !currentIds.has(productId))
    if (staleIds.length) {
      await queue.enqueue(staleIds)
      queued += staleIds.length
    }
  }
  return queued
}

module.exports = {
  PRICE_STATUS_RULES_VERSION,
  buildPriceFingerprint,
  buildCurrentPriceStatusRows,
  analyzePriceStatusBatchWithOriginOfferIsolation,
  isPersistablePriceStatusRow,
  createPriceStatusRefreshQueue,
  enqueueIncompletePriceStatuses,
  enqueuePendingPriceScaleArtifactStatuses,
  saveCurrentPriceStatuses,
}
