const path = require('path')
require('dotenv').config({ path: path.resolve(__dirname, '.env') })

const express = require('express')
const cors = require('cors')
const crypto = require('crypto')
const bcrypt = require('bcryptjs')
const { createClient } = require('@supabase/supabase-js')
const app = express()
app.set('trust proxy', 1)
const { normalizeOptionalReference } = require('./productFields')
const { normalizeDiscoStoredPrice } = require('./priceNormalization')
const { createAdminAuth } = require('./adminAuth')
const {
  createServiceRoleMiddleware,
  getAdminAuthDatabase,
  requireServiceRoleDatabase,
} = require('./services/serviceRole')
const { createDiscoSearchImportHandler } = require('./services/discoSearchImportHandler')
const {
  fetchDiscoPromotionBatch,
  InvalidDiscoPromotionBatchError,
} = require('./services/discoPromotionBatch')
const {
  createPriceStatusQueueErrorPayload,
  isPriceStatusQueueError,
} = require('./services/priceStatusQueueCapacityError')
const {
  assertCatalogWriteAllowed,
  isCatalogWriteBlocked,
  requireBrandProductWriteAllowed,
  requireCatalogWriteAllowedFromBody,
  requireCatalogWritesFor,
  requireOfferWriteAllowed,
  requireProductWriteAllowed,
} = require('./services/catalogMaintenance')
const {
  createCategoryIntegrityHandlers,
  isCatalogUuid,
  resolveCatalogClassification,
  validateProductClassification,
} = require('./services/categoryIntegrity')

app.use(cors({ exposedHeaders: ['X-Catalog-Cache'] }))
app.use(express.json())

const supabase = require('./supabase')
const supabaseAdmin = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? require('./supabaseAdmin')
  : null
const requireServiceRole = createServiceRoleMiddleware(supabaseAdmin)
const { analyzeProduct, createAnalysisContext } = require('./services/priceAnalysisService')
const {
  fetchDiscoPreviewReport,
  fetchDiscoPromotion,
  buildDiscoProductTaxonomyFields,
  getDiscoProductClassification,
  InvalidDiscoPromotionRequestError,
  isValidDiscoProduct,
  findPreviewMatches,
} = require('./services/discoImporter')
const {
  fetchPreview: fetchMamiPreview,
  findMatches: findMamiMatches,
  getInvalidReason: getMamiInvalidReason,
  isValidProduct: isValidMamiProduct,
  source: mamiSource,
} = require('./services/mamiImporter')
const {
  buildTaxonomyComparison,
  compareCrossSourceProducts,
  compareSimulationReport,
} = require('./services/importerContract')
const { syncMamiLowPrices } = require('./services/mamiPriceSync')
const { annotatePriceUpdateReversibility } = require('./services/priceUpdateReversibility')
const {
  fetchPreview: fetchCarrefourPreview,
  fetchProductById: fetchCarrefourProductById,
  findCarrefourLocalMatch,
  getCarrefourProductInvalidReason,
  isValidCarrefourProduct,
  normalizePostalCode,
} = require('./services/carrefourImporter')
const {
  DEFAULT_MAX_OFFERS_PER_RUN,
  MAX_OFFERS_PER_RUN,
  syncCarrefourPrices,
} = require('./services/carrefourPriceSync')
const CARREFOUR_IMPORT_BATCH_LIMIT = 5
const { syncDiscoPrices } = require('./services/discoPriceSync')
const { createCatalogPageCache } = require('./services/catalogPageCache')
const { getUserProvidedSupermarketLocations } = require('./services/userProvidedSupermarketLocations')
const { withSupabaseRetry } = require('./services/supabaseRetry')
const { auditCrossSourceProducts } = require('./services/crossSourceProductMatcher')
const { buildCatalogTaxonomyReview } = require('./services/catalogTaxonomyReview')
const {
  buildCatalogTaxonomyExamples,
  suggestCatalogMapping,
} = require('./services/catalogTaxonomy')
const { getPackageSizeReviewWarning } = require('./services/carrefourManifest')
const { getExistingCarrefourOfferConflict } = require('./services/carrefourReviewedImport')
const {
  clearReviewDecisions,
  deleteReviewDecision,
  listReviewDecisions,
  normalizePairKey,
  shouldGroupReviewDecision,
  summarizeReviewDecisions,
  upsertReviewDecision,
} = require('./services/reviewDecisionStore')
const {
  createCrossSourceDecisionReevaluationService,
  createReevaluationHandler,
} = require('./services/crossSourceDecisionReevaluation')
const {
  approvedMatchCompatibilityIssues,
  buildIdentitySnapshot,
  isProductMatchDecisionCurrent,
  listProductMatchDecisions,
  upsertProductMatchDecision,
} = require('./services/productMatchDecisionStore')
const {
  customerIpReadRateLimit,
  customerIpWriteRateLimit,
  customerPasswordResetIpRateLimit,
  customerPriceReportIpRateLimit,
  customerNotificationDeleteIpRateLimit,
  customerLoginIpRateLimit,
  customerReadRateLimit,
  customerWriteRateLimit,
  sharedListInvitationIpRateLimit,
  sharedListInvitationRateLimit,
  sharedListJoinIpRateLimit,
  sharedListJoinRateLimit,
  discoPromotionIpRateLimit,
  productTranslationIpRateLimit,
} = require('./rateLimiters')
const { getPasswordRecoveryFailure } = require('./passwordRecoveryErrors')
const { getCustomerConfirmationRedirectUrl, getFrontendUrl } = require('./passwordRecoveryRedirect')
const { searchCatalogProducts } = require('./services/catalogProductSearch')
const {
  sendSharedListInvitationPushNotification,
  sendSharedListItemAddedPushNotifications,
} = require('./services/sharedListPushNotifications')
const { createProductTranslationService } = require('./services/productTranslation')
const {
  PRICE_STATUS_RULES_VERSION,
  analyzePriceStatusBatchWithOriginOfferIsolation,
  createPriceStatusRefreshQueue,
  buildCurrentPriceStatusRows,
  enqueueIncompletePriceStatuses,
  enqueuePendingPriceScaleArtifactStatuses,
  saveCurrentPriceStatuses,
} = require('./services/currentPriceStatus')
const { createDurablePriceStatusRefreshQueue } = require('./services/durablePriceStatusQueue')
const { createDurablePriceStatusQueueMonitor } = require('./services/durablePriceStatusQueueMonitor')
const {
  createFreshPriceStatusAnalyzer,
  readLegacyComparableProducts,
} = require('./services/freshPriceStatusAnalysis')
const priceStatusRulesVersion = PRICE_STATUS_RULES_VERSION
const priceStatusBootstrapScope = process.env.PRICE_STATUS_BOOTSTRAP_SCOPE || 'all'
if (!['all', 'pending-scale-artifacts'].includes(priceStatusBootstrapScope)) {
  throw new Error(`Unsupported PRICE_STATUS_BOOTSTRAP_SCOPE: ${priceStatusBootstrapScope}`)
}
const catalogSortVersion = '2026-11-29-exclusive-status-v1'
const catalogPageCache = createCatalogPageCache()
const productTranslationService = createProductTranslationService({
  serviceUrl: process.env.TRANSLATION_SERVICE_URL,
  apiKey: process.env.TRANSLATION_SERVICE_API_KEY,
})
const publicDiscoSearchCache = new Map()
let catalogTaxonomyReviewCache = null
const publicDiscoSearchMaxResults = Math.min(500, Math.max(50, Number(process.env.DISCO_PUBLIC_SEARCH_MAX_RESULTS || 500)))
const analysisReader = supabase
const analysisWriter = supabaseAdmin
const requireProductCatalogWrite = requireProductWriteAllowed(analysisWriter)
const requireOfferCatalogWrite = requireOfferWriteAllowed(analysisWriter)
const requireBrandCatalogWrite = requireBrandProductWriteAllowed(analysisWriter)
const categoryIntegrityHandlers = createCategoryIntegrityHandlers({
  database: supabaseAdmin,
  logger: console,
})
const reevaluateCrossSourceDecisions = createReevaluationHandler(
  createCrossSourceDecisionReevaluationService({ database: supabaseAdmin }),
)
const durablePriceStatusQueueEnabled = process.env.PRICE_STATUS_DURABLE_QUEUE_ENABLED === 'true'
if (durablePriceStatusQueueEnabled && !supabaseAdmin) {
  throw new Error('PRICE_STATUS_DURABLE_QUEUE_ENABLED requires SUPABASE_SERVICE_ROLE_KEY')
}
const freshPriceStatusAnalyzer = createFreshPriceStatusAnalyzer({
  database: supabaseAdmin || supabase,
  analyzeProduct,
  createAnalysisContext,
  loadComparableProducts: durablePriceStatusQueueEnabled
    ? undefined
    : readLegacyComparableProducts,
  loadPriceUpdateLogs: durablePriceStatusQueueEnabled ? undefined : loadFreshPriceUpdateLogs,
})
const priceStatusQueue = durablePriceStatusQueueEnabled
  ? createDurablePriceStatusRefreshQueue({
    database: supabaseAdmin,
    refreshBatch: refreshCurrentPriceStatuses,
    onStatusSaved: invalidateCatalogPageCache,
  })
  : createPriceStatusRefreshQueue({
    refreshBatch: refreshCurrentPriceStatuses,
  })
if (durablePriceStatusQueueEnabled) priceStatusQueue.start()
const durablePriceStatusQueueMonitor = durablePriceStatusQueueEnabled && supabaseAdmin
  ? createDurablePriceStatusQueueMonitor({ database: supabaseAdmin })
  : null
if (durablePriceStatusQueueMonitor) durablePriceStatusQueueMonitor.start()
const sessionSecret = process.env.ADMIN_SESSION_SECRET || (
  process.env.NODE_ENV === 'production' ? null : 'arprice-local-dev-session-secret'
)
const {
  createAdminToken,
  requireAdmin: authenticateAdmin,
} = createAdminAuth({ sessionSecret })
function requireAdmin(req, res, next) {
  return authenticateAdmin(req, res, () => {
    const serviceRoleExemptPaths = new Set([
      '/upload-csv',
      '/admin/import/carrefour/status',
      '/admin/import/mami',
    ])
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
      && !serviceRoleExemptPaths.has(req.path)) {
      return requireServiceRole(req, res, next)
    }
    return next()
  })
}

const {
  classifyPriceVariation,
  parseMonetaryAmount,
  parsePrice,
  normalizeNumericValue,
} = require('./priceNormalization')

function sameMoneyValue(first, second) {
  const firstPrice = Number(first)
  const secondPrice = Number(second)
  if (!Number.isFinite(firstPrice) || !Number.isFinite(secondPrice)) return first === second
  return Number(firstPrice.toFixed(2)) === Number(secondPrice.toFixed(2))
}

function getRegularListPrice(item, cashPrice) {
  if (!Object.prototype.hasOwnProperty.call(item, 'listPrice')) return undefined
  const listPrice = Number(item.listPrice)
  return Number.isFinite(listPrice) && listPrice > Number(cashPrice)
    ? Number(listPrice.toFixed(2))
    : null
}

function getPriceChangeReviewResult(currentPrice, referenceOffers = []) {
  for (const offer of referenceOffers) {
    const assessment = classifyPriceVariation(offer.cash_price, currentPrice)
    if (assessment.status === 'requires_review') {
      return { ...assessment, referenceOfferId: offer.id ?? null }
    }
  }
  return null
}

function normalizeBrandName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}

function normalizeProductName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}

function extractProductMeasure(value) {
  const match = String(value || '').match(/\b(\d+(?:[.,]\d+)?)\s*(kg|kgs|kilo(?:s)?|g|gr|gramo(?:s)?|mg|l|lt|lts|litro(?:s)?|ml|cc|cl|unidad(?:es)?|un|uds?|u)\b/i)
  if (!match) return null
  const amount = Number(match[1].replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = match[2].toLowerCase()
  if (/^(?:kg|kgs|kilo)/.test(unit)) return { baseUnit: 'kg', amount }
  if (/^(?:g|gr|gramo)/.test(unit)) return { baseUnit: 'kg', amount: amount / 1000 }
  if (unit === 'mg') return { baseUnit: 'kg', amount: amount / 1000000 }
  if (/^(?:l|lt|lts|litro)/.test(unit)) return { baseUnit: 'l', amount }
  if (/^(?:ml|cc|cl)/.test(unit)) return { baseUnit: 'l', amount: amount / (unit === 'cl' ? 100 : 1000) }
  return { baseUnit: 'unit', amount }
}

function findCrossSourceProductMatch(item, products = [], source) {
  const name = normalizeProductName(item.name)
  const brand = normalizeBrandName(item.brand)
  if (!name || !brand) return null
  const itemEan = String(item.ean || '').trim()
  return (products || []).find((candidate) => {
    if (!candidate || candidate.source === source) return false
    if (normalizeProductName(candidate.name) !== name) return false
    if (normalizeBrandName(candidate.brand || candidate.brands?.name) !== brand) return false
    const candidateEan = String(candidate.ean || '').trim()
    if (itemEan && candidateEan && itemEan !== candidateEan) return false
    const itemMeasure = extractProductMeasure(item.name)
    const candidateMeasure = extractProductMeasure(candidate.name)
    return !itemMeasure || !candidateMeasure
      || (itemMeasure.baseUnit === candidateMeasure.baseUnit && Math.abs(itemMeasure.amount - candidateMeasure.amount) < 0.000001)
  }) || null
}

async function readAllProductsForImport(select) {
  return readAllRowsForImport('products', select)
}

async function readCarrefourMatchCandidates(items) {
  const sourceIds = [...new Set(items.map((item) => String(item.sourceProductId || '').trim()).filter(Boolean))]
  const eans = [...new Set(items.map((item) => String(item.ean || '').trim()).filter(Boolean))]
  const select = 'id, name, source, source_product_id, ean, brands(name), offers(id, supermarket, cash_price, list_price, source_product_id, source_sku, source_url)'
  const requests = []
  if (sourceIds.length) {
    requests.push(analysisReader.from('products')
      .select(select)
      .eq('source', 'carrefour')
      .in('source_product_id', sourceIds))
  }
  if (eans.length) {
    requests.push(analysisReader.from('products').select(select).in('ean', eans))
  }
  const results = await Promise.all(requests)
  const error = results.find((result) => result.error)?.error
  if (error) return { data: null, error }
  const candidates = new Map()
  for (const result of results) {
    for (const product of result.data || []) candidates.set(String(product.id), product)
  }
  return { data: [...candidates.values()], error: null }
}

async function readAllRowsForImport(table, select, reader = analysisReader) {
  const rows = []
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await reader.from(table).select(select).range(from, from + pageSize - 1)
    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < pageSize) break
  }
  return { data: rows, error: null }
}

app.get('/taxonomy', async (req, res) => {
  try {
    const [{ data: categories, error: categoriesError }, { data: subcategories, error: subcategoriesError }] = await Promise.all([
      supabase.from('categories').select('id, name').order('name'),
      supabase.from('subcategories').select('id, category_id, name').order('name'),
    ])
    if (categoriesError || subcategoriesError) {
      console.error('Supabase taxonomy error:', categoriesError || subcategoriesError)
      return res.status(500).json({ error: 'Error fetching taxonomy' })
    }

    const { data: taxonomyCounts, error: countsError } = await supabase.rpc('catalog_taxonomy_counts')
    if (countsError) {
      console.error('Supabase taxonomy counts error:', countsError)
      return res.status(500).json({ error: 'Error fetching taxonomy' })
    }

    const categoryCounts = new Map()
    const subcategoryCounts = new Map()
    for (const row of taxonomyCounts || []) {
      if (row.category_id) categoryCounts.set(String(row.category_id), (categoryCounts.get(String(row.category_id)) || 0) + Number(row.product_count || 0))
      if (row.subcategory_id) subcategoryCounts.set(String(row.subcategory_id), Number(row.product_count || 0))
    }
    const subcategoriesByCategory = new Map()
    for (const subcategory of subcategories || []) {
      const list = subcategoriesByCategory.get(String(subcategory.category_id)) || []
      list.push({ ...subcategory, productCount: subcategoryCounts.get(String(subcategory.id)) || 0 })
      subcategoriesByCategory.set(String(subcategory.category_id), list)
    }
    res.json((categories || []).map((category) => ({
      ...category,
      productCount: categoryCounts.get(String(category.id)) || 0,
      subcategories: subcategoriesByCategory.get(String(category.id)) || [],
    })))
  } catch (error) {
    console.error('Error fetching taxonomy', error)
    res.status(500).json({ error: 'Error fetching taxonomy' })
  }
})

app.get('/admin/import/disco/preview', requireAdmin, async (req, res) => {
  try {
    const query = String(req.query.query || '').slice(0, 100)
    const from = Math.max(0, Number(req.query.from || 0))
    const requestedTo = Number.isFinite(Number(req.query.to)) ? Number(req.query.to) : 99
    const to = Math.max(from, requestedTo)
    const [previewReport, localProductsResult] = await Promise.all([
      fetchDiscoPreviewReport({ query, from, to }),
      readAllProductsForImport('id, name, source, source_product_id, ean'),
    ])
    const { data: localProducts, error: productsError } = localProductsResult
    if (productsError) return res.status(500).json({ error: 'No se pudo consultar el inventario local' })
    res.json({ source: 'Disco', query, from, to, products: findPreviewMatches(previewReport.products, localProducts || []), discarded: previewReport.discarded })
  } catch (error) {
    console.error('Error fetching Disco preview', error)
    res.status(502).json({ error: error.message || 'No se pudo consultar Disco' })
  }
})

app.get('/admin/import/mami/preview', requireAdmin, async (req, res) => {
  try {
    const query = String(req.query.query || '').slice(0, 100)
    const from = Math.max(0, Number(req.query.from || 0))
    const requestedTo = Number.isFinite(Number(req.query.to)) ? Number(req.query.to) : 99
    const to = Math.max(from, requestedTo)
    const [previewReport, localProductsResult, { data: categories, error: categoriesError }, { data: subcategories, error: subcategoriesError }] = await Promise.all([
      fetchMamiPreview({ query, from, to }),
      readAllProductsForImport('id, name, source, source_product_id, ean, brands(name), offers(id, supermarket, cash_price, list_price)'),
      analysisReader.from('categories').select('id, name'),
      analysisReader.from('subcategories').select('id, name, category_id'),
    ])
    const { data: localProducts, error: productsError } = localProductsResult
    if (productsError || categoriesError || subcategoriesError) {
      const catalogError = productsError || categoriesError || subcategoriesError
      console.error('Error loading Mami preview catalog', catalogError)
      return res.status(500).json({ error: 'No se pudo consultar el inventario local o el catálogo de categorías', detail: catalogError?.message || 'Error desconocido del catálogo' })
    }
    const comparison = compareSimulationReport({
      source: mamiSource,
      isValidProduct: isValidMamiProduct,
      getInvalidReason: getMamiInvalidReason,
      findMatches: findMamiMatches,
    }, previewReport, localProducts || [])
    if (!previewReport.sourceRead?.htmlFetched || (!previewReport.sourceRead.categoryRouteCount && !previewReport.sourceRead.productRouteCount)) {
      return res.status(503).json({
        error: 'Mami no entregó un catálogo navegable',
        detail: previewReport.sourceRead || null,
        retryable: true,
      })
    }
    const taxonomyComparison = (previewReport.products || []).map((product) => ({
      ...buildTaxonomyComparison(product, categories || [], subcategories || []),
      sourceProductId: product.sourceProductId,
      name: product.name,
    }))
    const products = findMamiMatches(previewReport.products, localProducts || []).map((product) => {
      const mapping = suggestCatalogMapping({
        ...product,
        name: product.name,
        brand: product.brand,
        source_category: product.sourceCategory,
        source_subcategory: product.proposedSubcategory,
      })
      const hasManualTaxonomy = ['manual', 'manual_override'].includes(product.mappingStatus)
      return {
        ...product,
        proposedCategory: hasManualTaxonomy
          ? product.proposedCategory || null
          : mapping.status === 'determined' ? mapping.category : null,
        proposedSubcategory: hasManualTaxonomy
          ? product.proposedSubcategory || null
          : mapping.status === 'determined' ? mapping.subcategory : null,
        mappingStatus: hasManualTaxonomy ? product.mappingStatus : (mapping.status === 'determined'
          ? 'propuesta_automatica'
          : mapping.status === 'ambiguous' ? 'revision_manual' : 'pendiente'),
        taxonomySuggestionStatus: mapping.status,
        taxonomySuggestionConfidence: mapping.confidence,
        taxonomySuggestionReason: mapping.reason,
        taxonomySuggestionRule: mapping.rule,
      }
    })
    res.json({
      source: mamiSource,
      query,
      from,
      to,
      products,
      discarded: previewReport.discarded,
      dryRun: true,
      writeSafety: {
        productWritesAllowed: false,
        priceHistoryWritesAllowed: false,
        mutationSurface: 'preview_only',
        reason: 'Mami preview is simulation-only and must not touch product or price_history tables',
      },
      comparison,
      taxonomyComparison,
    })
  } catch (error) {
    console.error('Error fetching Mami preview', error)
    res.status(502).json({ error: error.message || 'No se pudo consultar Mami' })
  }
})

app.post('/admin/import/carrefour/sync', requireAdmin, async (req, res) => {
  try {
    const postalCode = normalizePostalCode(
      req.body?.postalCode || process.env.CARREFOUR_SYNC_POSTAL_CODE || '5186',
    )
    if (!postalCode) return res.status(400).json({ error: 'Ingresá un código postal argentino válido' })
    const result = await syncCarrefourPrices({
      database: supabaseAdmin,
      postalCode,
      onCatalogChange: invalidateCatalogPageCache,
      maxOffersPerRun: carrefourSyncMaxOffersPerRun,
      adminUsername: req.admin,
    })
    for (const entry of result.updated) {
      if (entry.previousCashPrice !== entry.updatedCashPrice) {
        scheduleRelatedPriceStatusRefresh(entry.productId)
      }
    }
    res.json({
      source: 'carrefour',
      postalCode,
      checked: result.checked,
      updated: result.updated,
      unchanged: result.unchanged.length,
      unavailable: result.unavailable,
      suspicious: result.suspicious,
      identityMismatch: result.identityMismatch,
      needsReview: result.needsReview,
      errors: result.errors,
      batchLimit: result.batchLimit,
      nextOfferId: result.nextOfferId,
      wrapped: result.wrapped,
      writesPerformed: result.updated.length > 0,
    })
  } catch (error) {
    console.error('Error synchronizing Carrefour prices', error)
    if (isPriceStatusQueueError(error)) {
      return res.status(503).json(createPriceStatusQueueErrorPayload(error, { rolledBack: null }))
    }
    if (error.operationId) {
      return res.status(error.resultUnknown ? 503 : 502).json({
        code: error.resultUnknown ? 'price_sync_result_unknown' : 'carrefour_sync_failed',
        ...(error.resultUnknown ? { resultUnknown: true } : {}),
        operationId: error.operationId,
        partialWriteState: error.resultUnknown ? 'unknown' : 'rolled_back',
        error: error.resultUnknown
          ? 'No se pudo confirmar el resultado de la sincronización Carrefour. Verifica las ofertas y el registro antes de reintentar.'
          : 'La sincronización Carrefour fue rechazada y sus cambios transaccionales se revirtieron.',
        detail: error.message,
      })
    }
    res.status(502).json({ error: error.message || 'No se pudieron sincronizar los precios de Carrefour' })
  }
})

app.get('/admin/import/carrefour/preview', requireAdmin, async (req, res) => {
  try {
    const query = String(req.query.query || '').trim().slice(0, 100)
    const postalCode = normalizePostalCode(req.query.postalCode)
    if (!postalCode) return res.status(400).json({ error: 'Ingresá un código postal argentino válido' })
    const from = req.query.from === undefined ? 0 : Number(req.query.from)
    const limit = req.query.limit === undefined ? 20 : Number(req.query.limit)
    if (!Number.isInteger(from) || from < 0 || from > 2000) {
      return res.status(400).json({ error: 'El desplazamiento de la búsqueda debe estar entre 0 y 2000' })
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      return res.status(400).json({ error: 'El tamaño de página debe estar entre 1 y 20' })
    }

    const previewReport = await fetchCarrefourPreview({ query, postalCode, from, limit })
    const [localProductsResult, { data: categories, error: categoriesError }, { data: subcategories, error: subcategoriesError }] = await Promise.all([
      readCarrefourMatchCandidates(previewReport.products),
      analysisReader.from('categories').select('id, name'),
      analysisReader.from('subcategories').select('id, name, category_id'),
    ])
    const { data: localProducts, error: productsError } = localProductsResult
    const catalogError = productsError || categoriesError || subcategoriesError
    if (catalogError) {
      console.error('Error loading catalog for Carrefour preview', catalogError)
      return res.status(500).json({
        error: 'No se pudo consultar el inventario local o el catálogo de categorías',
        detail: catalogError.code === 'PGRST204' || catalogError.code === '42703'
          ? 'Verifica las migraciones 20260826_external_catalog.sql, 20261023_carrefour_price_history.sql y 20261029_carrefour_offer_identity.sql antes de consultar Carrefour.'
          : catalogError.message || 'Error desconocido del catálogo',
      })
    }

    const eanCounts = new Map()
    for (const product of previewReport.products) {
      const ean = String(product.ean || '')
      eanCounts.set(ean, (eanCounts.get(ean) || 0) + 1)
    }
    const products = previewReport.products.map((product) => {
      const match = findCarrefourLocalMatch(product, localProducts || [])
      const suggestion = suggestCatalogMapping({
        ...product,
        name: product.name,
        brand: product.brand,
        source_category: product.sourceCategory,
      })
      const proposedCategory = suggestion?.category || null
      const proposedSubcategory = suggestion?.subcategory || null
      const category = (categories || []).find((candidate) => candidate.name === proposedCategory)
      const subcategory = (subcategories || []).find((candidate) => (
        candidate.name === proposedSubcategory
        && String(candidate.category_id) === String(category?.id)
      ))
      const existingOffer = match.product?.offers?.find((offer) => offer.supermarket === 'Carrefour') || null
      const packageSizeReviewWarning = match.product
        ? getPackageSizeReviewWarning(product.name, match.product.name)
        : null
      const referenceOffers = (match.product?.offers || []).map((offer) => ({
        supermarket: offer.supermarket,
        cashPrice: Number(offer.cash_price),
        listPrice: Number(offer.list_price) || null,
      })).filter((offer) => Number.isFinite(offer.cashPrice) && offer.cashPrice > 0)
      const comparablePrices = [Number(product.price), ...referenceOffers.map((offer) => offer.cashPrice)]
        .filter((price) => Number.isFinite(price) && price > 0)
      const priceRatio = comparablePrices.length > 1
        ? Math.max(...comparablePrices) / Math.min(...comparablePrices)
        : 1
      const priceReviewWarnings = priceRatio >= 3
        ? [`El precio difiere ${priceRatio.toFixed(2)}x de otra oferta del mismo producto`]
        : []
      const mappingReady = Boolean(category && subcategory)
      return {
        ...product,
        proposedCategory,
        proposedSubcategory,
        mappingStatus: suggestion.status === 'ambiguous'
          ? 'revision_manual'
          : mappingReady ? 'propuesta_automatica' : 'pendiente',
        taxonomySuggestionStatus: suggestion.status,
        taxonomySuggestionConfidence: suggestion.confidence,
        taxonomySuggestionReason: suggestion.reason,
        taxonomySuggestionRule: suggestion.rule,
        existingProduct: match.product
          ? { id: match.product.id, name: match.product.name, matchedBy: match.matchedBy }
          : null,
        existingOffer: existingOffer
          ? {
            id: existingOffer.id,
            cashPrice: Number(existingOffer.cash_price),
            listPrice: Number(existingOffer.list_price) || null,
          }
          : null,
        referenceOffers,
        priceReviewWarnings,
        packageSizeReviewWarning,
        importBlockedReason: match.ambiguous
          ? match.reason
          : eanCounts.get(String(product.ean || '')) > 1
            ? 'El GTIN aparece en más de un resultado de Carrefour'
            : packageSizeReviewWarning
              || (!match.product && !mappingReady ? 'Falta mapeo de categoría y subcategoría' : null),
      }
    })

    res.json({
      source: 'carrefour',
      query,
      postalCode,
      from,
      products,
      discarded: previewReport.discarded,
      resultLimit: previewReport.resultLimit,
      hasMore: previewReport.hasMore,
      dryRun: true,
      writeSafety: {
        productWritesAllowed: false,
        priceHistoryWritesAllowed: false,
        mutationSurface: 'preview_only',
        reason: 'Carrefour preview only reads the regional catalog and local references; it does not write products or offers.',
      },
    })
  } catch (error) {
    console.error('Error fetching Carrefour preview', error)
    res.status(502).json({ error: error.message || 'No se pudo consultar el catálogo de Carrefour' })
  }
})

app.post('/admin/import/carrefour/status', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const requestedProducts = Array.isArray(req.body?.products) ? req.body.products : []
    if (!requestedProducts.length || requestedProducts.length > CARREFOUR_IMPORT_BATCH_LIMIT) {
      return res.status(400).json({ error: `La consulta de estado permite entre 1 y ${CARREFOUR_IMPORT_BATCH_LIMIT} productos` })
    }
    const products = requestedProducts.map((item) => ({
      sourceProductId: String(item?.sourceProductId || '').trim(),
      ean: String(item?.ean || '').trim(),
      expectedPrice: Number(item?.expectedPrice),
    }))
    if (products.some((item) => (
      !/^\d{1,20}$/.test(item.sourceProductId)
      || !/^\d{8,14}$/.test(item.ean)
      || !Number.isFinite(item.expectedPrice)
      || item.expectedPrice <= 0
    ))) {
      return res.status(400).json({ error: 'La consulta de estado contiene identificadores o precios inválidos' })
    }

    const [sourceResult, eanResult] = await Promise.all([
      analysisReader.from('products')
        .select('id, name, source, source_product_id, ean, offers(id, supermarket, cash_price, list_price)')
        .eq('source', 'carrefour')
        .in('source_product_id', products.map((item) => item.sourceProductId)),
      analysisReader.from('products')
        .select('id, name, source, source_product_id, ean, offers(id, supermarket, cash_price, list_price)')
        .in('ean', [...new Set(products.map((item) => item.ean))]),
    ])
    const catalogError = sourceResult.error || eanResult.error
    if (catalogError) {
      console.error('Error reconciling Carrefour import status', catalogError)
      return res.status(500).json({ error: 'No se pudo verificar el estado del lote Carrefour' })
    }
    const catalogProducts = new Map()
    for (const product of [...(sourceResult.data || []), ...(eanResult.data || [])]) {
      catalogProducts.set(String(product.id), product)
    }
    const productRows = [...catalogProducts.values()]
    const offerIds = productRows.flatMap((product) => (product.offers || [])
      .filter((offer) => offer.supermarket === 'Carrefour')
      .map((offer) => offer.id))
    let historyByOfferId = new Set()
    let summaryByOfferId = new Map()
    if (offerIds.length) {
      const historyResults = await Promise.all(offerIds.map((offerId) => analysisReader.from('price_history')
        .select('offer_id')
        .eq('offer_id', offerId)
        .eq('source', 'carrefour_import')
        .limit(1)))
      const historyError = historyResults.find((result) => result.error)?.error
      if (historyError) {
        console.error('Error checking Carrefour import history', historyError)
        return res.status(500).json({ error: 'No se pudo verificar el historial del lote Carrefour' })
      }
      historyByOfferId = new Set(historyResults
        .flatMap((result) => result.data || [])
        .map((row) => String(row.offer_id)))
      const { data: summaryRows, error: summaryError } = await analysisReader.from('catalog_offer_price_summary')
        .select('offer_id, normalized_price')
        .in('offer_id', offerIds)
      if (summaryError) {
        console.error('Error checking Carrefour price summaries', summaryError)
        return res.status(500).json({ error: 'No se pudo verificar el resumen de precios del lote Carrefour' })
      }
      summaryByOfferId = new Map((summaryRows || []).map((row) => [String(row.offer_id), Number(row.normalized_price)]))
    }

    const results = products.map((item) => {
      const match = findCarrefourLocalMatch(item, productRows)
      if (match.ambiguous) return { ...item, status: 'ambiguous', reason: match.reason }
      if (!match.product) return { ...item, status: 'not_found' }
      const offer = (match.product.offers || []).find((candidate) => candidate.supermarket === 'Carrefour')
      if (!offer) {
        return { ...item, status: 'product_without_offer', productId: match.product.id, matchedBy: match.matchedBy }
      }
      if (!sameMoneyValue(offer.cash_price, item.expectedPrice)) {
        return {
          ...item,
          status: 'price_mismatch',
          productId: match.product.id,
          offerId: offer.id,
          actualPrice: Number(offer.cash_price),
        }
      }
      if (!historyByOfferId.has(String(offer.id))) {
        return {
          ...item,
          status: 'offer_without_history',
          productId: match.product.id,
          offerId: offer.id,
        }
      }
      if (!sameMoneyValue(summaryByOfferId.get(String(offer.id)), item.expectedPrice)) {
        return {
          ...item,
          status: 'offer_without_summary',
          productId: match.product.id,
          offerId: offer.id,
          summaryPrice: summaryByOfferId.get(String(offer.id)) ?? null,
        }
      }
      return {
        ...item,
        status: 'complete',
        productId: match.product.id,
        offerId: offer.id,
        matchedBy: match.matchedBy,
      }
    })
    res.json({ source: 'carrefour', products: results })
  } catch (error) {
    console.error('Error checking Carrefour import status', error)
    res.status(500).json({ error: 'No se pudo verificar el estado del lote Carrefour' })
  }
})

app.post('/admin/import/carrefour/execute', requireAdmin, async (req, res) => {
  const createdProductIds = []
  const createdOfferIds = []
  const createdHistoryIds = []
  const createdBrandIds = []
  const updatedOfferPrices = []
  try {
    const postalCode = normalizePostalCode(req.body?.postalCode)
    const batchId = String(req.body?.batchId || '').trim()
    if (batchId && !/^[a-zA-Z0-9._:-]{1,100}$/.test(batchId)) {
      return res.status(400).json({ error: 'El identificador del lote no es válido' })
    }
    const requestedIds = Array.isArray(req.body?.productIds) ? req.body.productIds : []
    const productIds = [...new Set(requestedIds.map((id) => String(id || '').trim()))]
    const reviewSafeRun = req.body?.reviewSafeRun === true
    const requestedApprovedMatches = Array.isArray(req.body?.approvedMatches)
      ? req.body.approvedMatches
      : []
    const requestedApprovedNoComparables = Array.isArray(req.body?.approvedNoComparables)
      ? req.body.approvedNoComparables
      : []
    const newProductIds = Array.isArray(req.body?.newProductIds)
      ? [...new Set(req.body.newProductIds.map((id) => String(id || '').trim()))]
      : []
    const addOfferIds = Array.isArray(req.body?.addOfferIds)
      ? [...new Set(req.body.addOfferIds.map((id) => String(id || '').trim()))]
      : []
    const approvedMatches = requestedApprovedMatches.map((match) => ({
      sourceProductId: String(match?.sourceProductId || '').trim(),
      decisionId: String(match?.decisionId || '').trim(),
    }))
    const approvedNoComparables = requestedApprovedNoComparables.map((decision) => ({
      sourceProductId: String(decision?.sourceProductId || '').trim(),
      decisionId: String(decision?.decisionId || '').trim(),
    }))
    const approvedDecisionSourceIds = [
      ...approvedMatches.map((match) => match.sourceProductId),
      ...approvedNoComparables.map((decision) => decision.sourceProductId),
    ]
    const reviewSafeSourceIds = [
      ...approvedDecisionSourceIds,
      ...newProductIds,
      ...addOfferIds,
    ]
    if (!postalCode) return res.status(400).json({ error: 'Ingresá un código postal argentino válido' })
    if (!productIds.length) return res.status(400).json({ error: 'Seleccioná al menos un producto de Carrefour' })
    if (productIds.length > CARREFOUR_IMPORT_BATCH_LIMIT) {
      return res.status(400).json({ error: `La importación controlada permite hasta ${CARREFOUR_IMPORT_BATCH_LIMIT} productos por lote` })
    }
    if (productIds.some((id) => !/^\d{1,20}$/.test(id))) {
      return res.status(400).json({ error: 'La selección contiene identificadores de Carrefour inválidos' })
    }
    if ((reviewSafeRun && req.body?.bulkRun !== true)
      || (!reviewSafeRun && (requestedApprovedMatches.length || requestedApprovedNoComparables.length))
      || (!reviewSafeRun && (newProductIds.length || addOfferIds.length))
      || (reviewSafeRun && (
        reviewSafeSourceIds.length !== productIds.length
        || new Set(reviewSafeSourceIds).size !== reviewSafeSourceIds.length
        || reviewSafeSourceIds.some((id) => !productIds.includes(id))
        || [...approvedMatches, ...approvedNoComparables].some((match) => (
          !/^\d{1,20}$/.test(match.sourceProductId)
          || !/^[\w.-]{1,100}$/.test(match.decisionId)
          || !productIds.includes(match.sourceProductId)
        ))
        || new Set(approvedDecisionSourceIds).size !== approvedDecisionSourceIds.length
      ))) {
      return res.status(400).json({ error: 'Las equivalencias aprobadas no coinciden con la selección del lote' })
    }

    const currentProducts = []
    for (const productId of productIds) {
      const product = await fetchCarrefourProductById(productId, { postalCode })
      if (!product) {
        return res.status(502).json({
          error: `Carrefour no devolvió el producto ${productId}; no se realizaron escrituras`,
          noWrites: true,
          missingSourceProductId: productId,
        })
      }
      if (String(product.sourceProductId) !== productId || !isValidCarrefourProduct(product)) {
        return res.status(409).json({
          error: `El producto ${productId} dejó de cumplir las validaciones de importación`,
          reason: getCarrefourProductInvalidReason(product) || 'Producto no válido',
          noWrites: true,
        })
      }
      currentProducts.push(product)
    }

    const selectedEanCounts = new Map()
    for (const product of currentProducts) {
      selectedEanCounts.set(product.ean, (selectedEanCounts.get(product.ean) || 0) + 1)
    }
    const repeatedGtins = [...selectedEanCounts]
      .filter(([, count]) => count > 1)
      .map(([ean]) => ean)
    if (repeatedGtins.length) {
      return res.status(409).json({
        error: 'La selección incluye varios productos de Carrefour con el mismo GTIN; no se realizaron escrituras.',
        repeatedGtins,
        noWrites: true,
      })
    }

    const [
      { data: categories, error: categoriesError },
      { data: subcategories, error: subcategoriesError },
      { data: brands, error: brandsError },
      existingProductsResult,
    ] = await Promise.all([
      analysisReader.from('categories').select('id, name'),
      analysisReader.from('subcategories').select('id, name, category_id'),
      readAllRowsForImport('brands', 'id, name'),
      readCarrefourMatchCandidates(currentProducts),
    ])
    const { data: existingProducts, error: productsError } = existingProductsResult
    const catalogError = categoriesError || subcategoriesError || brandsError || productsError
    if (catalogError) {
      console.error('Error loading catalog for Carrefour import', catalogError)
      return res.status(500).json({
        error: 'No se pudo consultar el catálogo local',
        detail: catalogError.code === 'PGRST204' || catalogError.code === '42703'
          ? 'Verifica las migraciones 20260826_external_catalog.sql y 20261023_carrefour_price_history.sql antes de importar Carrefour.'
          : catalogError.message,
      })
    }

    const approvedMatchBySource = new Map()
    const approvedNoComparableBySource = new Map()
    if (reviewSafeRun && approvedDecisionSourceIds.length) {
      let savedDecisions
      try {
        savedDecisions = await listProductMatchDecisions({
          source: 'carrefour',
          sourceProductIds: approvedDecisionSourceIds,
          database: supabaseAdmin,
        })
      } catch (error) {
        console.error('Error loading approved Carrefour match decisions', error)
        return res.status(500).json({
          error: 'No se pudieron verificar las equivalencias aprobadas',
          noWrites: true,
        })
      }

      const decisionsById = new Map((savedDecisions || []).map((decision) => [String(decision.id), decision]))
      const requestedDecisions = [
        ...approvedMatches.map((requested) => ({ ...requested, decisionType: 'match' })),
        ...approvedNoComparables.map((requested) => ({ ...requested, decisionType: 'no_comparable' })),
      ].map((requested) => ({
        requested,
        decision: decisionsById.get(requested.decisionId) || null,
      }))
      const invalidDecision = requestedDecisions.find(({ requested, decision }) => (
        !decision
        || decision.source !== 'carrefour'
        || String(decision.source_product_id) !== requested.sourceProductId
        || decision.decision_type !== requested.decisionType
        || decision.status !== 'approved'
        || (requested.decisionType === 'match'
          && (decision.local_product_id === null || decision.local_product_id === undefined))
        || (requested.decisionType === 'no_comparable' && decision.local_product_id !== null)
      ))
      if (invalidDecision) {
        return res.status(409).json({
          error: `La decisión aprobada de Carrefour ${invalidDecision.requested.sourceProductId} ya no está disponible`,
          noWrites: true,
        })
      }

      const matchDecisions = requestedDecisions.filter(({ requested }) => requested.decisionType === 'match')
      const noComparableDecisions = requestedDecisions.filter(({ requested }) => requested.decisionType === 'no_comparable')
      const targetIds = [...new Set(matchDecisions.map(({ decision }) => String(decision.local_product_id)))]
      if (targetIds.length !== matchDecisions.length) {
        return res.status(409).json({
          error: 'Dos productos de Carrefour apuntan al mismo producto local; requiere revisión manual',
          noWrites: true,
        })
      }
      let targetProducts = []
      if (targetIds.length) {
        const targetResult = await analysisReader
          .from('products')
          .select('id, name, source, source_product_id, source_sku, ean, brands(name), offers(id, supermarket, cash_price, list_price, source_product_id, source_sku, source_url)')
          .in('id', targetIds)
        if (targetResult.error) {
          console.error('Error loading approved Carrefour match targets', targetResult.error)
          return res.status(500).json({
            error: 'No se pudieron consultar los productos aprobados como referencia',
            noWrites: true,
          })
        }
        targetProducts = targetResult.data || []
      }
      const targetProductsById = new Map(targetProducts.map((product) => [String(product.id), product]))
      const currentProductsBySourceId = new Map(currentProducts.map((product) => [
        String(product.sourceProductId),
        product,
      ]))
      for (const { requested, decision } of matchDecisions) {
        const sourceProduct = currentProductsBySourceId.get(requested.sourceProductId)
        const targetProduct = targetProductsById.get(String(decision.local_product_id))
        if (!targetProduct || String(targetProduct.source || '').toLowerCase() === 'carrefour') {
          return res.status(409).json({
            error: `La referencia local de Carrefour ${requested.sourceProductId} ya no es válida`,
            noWrites: true,
          })
        }
        const currentDecision = isProductMatchDecisionCurrent(decision, sourceProduct, targetProduct)
        if (!currentDecision.current) {
          return res.status(409).json({
            error: `La identidad del producto ${requested.sourceProductId} cambió desde su aprobación`,
            staleReasons: currentDecision.reasons,
            noWrites: true,
          })
        }
        approvedMatchBySource.set(requested.sourceProductId, targetProduct)
      }
      for (const { requested, decision } of noComparableDecisions) {
        const sourceProduct = currentProductsBySourceId.get(requested.sourceProductId)
        const currentDecision = isProductMatchDecisionCurrent(decision, sourceProduct)
        if (!currentDecision.current) {
          return res.status(409).json({
            error: `La identidad del producto ${requested.sourceProductId} cambió desde su revisión`,
            staleReasons: currentDecision.reasons,
            noWrites: true,
          })
        }
        approvedNoComparableBySource.set(requested.sourceProductId, decision)
      }
    }

    const imported = []
    const updated = []
    const unchanged = []
    const skipped = []
    const authorizedCreateIds = new Set([
      ...newProductIds,
      ...approvedNoComparableBySource.keys(),
    ])
    const brandCache = new Map()
    const productCache = [...(existingProducts || [])]
    for (const approvedProduct of approvedMatchBySource.values()) {
      if (!productCache.some((product) => String(product.id) === String(approvedProduct.id))) {
        productCache.push(approvedProduct)
      }
    }
    const findImportMatch = (item) => {
      const approvedProduct = approvedMatchBySource.get(String(item.sourceProductId))
      if (!approvedProduct) return findCarrefourLocalMatch(item, productCache)
      const identityMatch = findCarrefourLocalMatch(item, productCache)
      if (identityMatch.ambiguous) return identityMatch
      if (identityMatch.product
        && String(identityMatch.product.id) !== String(approvedProduct.id)) {
        return {
          product: null,
          matchedBy: null,
          ambiguous: true,
          reason: 'Los identificadores actuales apuntan a un producto distinto de la equivalencia aprobada',
        }
      }
      return {
        product: approvedProduct,
        matchedBy: 'approved_review_decision',
        ambiguous: false,
        reason: null,
      }
    }
    const importTargetsByProductId = new Map()
    for (const item of currentProducts) {
      const match = findImportMatch(item)
      if (!match.product) continue
      const productId = String(match.product.id)
      const sourceIds = importTargetsByProductId.get(productId) || []
      sourceIds.push(String(item.sourceProductId))
      importTargetsByProductId.set(productId, sourceIds)
    }
    const duplicateImportTargets = [...importTargetsByProductId]
      .filter(([, sourceIds]) => sourceIds.length > 1)
      .map(([productId, sourceIds]) => ({ productId, sourceProductIds: sourceIds }))
    if (reviewSafeRun && duplicateImportTargets.length) {
      return res.status(409).json({
        error: 'Varios productos de Carrefour apuntan al mismo producto local; requiere revisión manual.',
        duplicateImportTargets,
        noWrites: true,
      })
    }
    const packageSizeWarnings = currentProducts.flatMap((item) => {
      const match = findImportMatch(item)
      if (!match.product) return []
      const warning = getPackageSizeReviewWarning(item.name, match.product.name)
      return warning ? [{ sourceProductId: item.sourceProductId, productId: match.product.id, reason: warning }] : []
    })
    if (packageSizeWarnings.length) {
      return res.status(409).json({
        error: 'Hay diferencias de presentación que requieren revisión manual; no se realizaron escrituras.',
        packageSizeWarnings,
        noWrites: true,
      })
    }
    const scaleChangeWarnings = currentProducts.flatMap((item) => {
      const match = findImportMatch(item)
      if (match.ambiguous || !match.product) return []
      const priceReview = getPriceChangeReviewResult(item.price, match.product.offers || [])
      return priceReview
        ? [{
          sourceProductId: item.sourceProductId,
          productId: match.product.id,
          reason: `Variación de precio ${priceReview.ratio}x requiere revisión`,
          priceReview,
        }]
        : []
    })
    if (scaleChangeWarnings.length) {
      return res.status(409).json({
        error: 'La importación contiene variaciones de precio de escala que requieren revisión; no se realizaron escrituras.',
        priceWarnings: scaleChangeWarnings,
        noWrites: true,
      })
    }
    if (req.body?.bulkRun === true) {
      const priceWarnings = currentProducts.flatMap((item) => {
        const match = findImportMatch(item)
        if (match.ambiguous) return [{ sourceProductId: item.sourceProductId, reason: match.reason }]
        const referencePrices = (match.product?.offers || [])
          .map((offer) => Number(offer.cash_price))
          .filter((price) => Number.isFinite(price) && price > 0)
        const prices = [Number(item.price), ...referencePrices]
          .filter((price) => Number.isFinite(price) && price > 0)
        const ratio = prices.length > 1 ? Math.max(...prices) / Math.min(...prices) : 1
        return ratio >= 3
          ? [{ sourceProductId: item.sourceProductId, reason: `La diferencia de precio es ${ratio.toFixed(2)}x` }]
          : []
      })
      if (priceWarnings.length) {
        return res.status(409).json({
          error: 'El lote contiene precios que requieren revisión manual; no se realizaron escrituras',
          priceWarnings,
          noWrites: true,
        })
      }
    }
    if (reviewSafeRun) {
      const existingOfferConflicts = currentProducts.flatMap((item) => {
        const match = findImportMatch(item)
        if (match.ambiguous) return [{ sourceProductId: item.sourceProductId, reason: match.reason }]
        const conflict = getExistingCarrefourOfferConflict(item, match.product)
        return conflict ? [{ sourceProductId: item.sourceProductId, reason: conflict }] : []
      })
      if (existingOfferConflicts.length) {
        return res.status(409).json({
          error: 'Hay ofertas existentes que requieren revisión manual; no se realizaron escrituras.',
          conflicts: existingOfferConflicts,
          noWrites: true,
        })
      }
    }
    const failImport = (message, detail) => {
      const error = new Error(detail || message)
      error.importFailure = true
      error.publicMessage = message
      throw error
    }

    for (const item of currentProducts) {
      const sourceProductId = String(item.sourceProductId)
      const match = findImportMatch(item)
      if (match.ambiguous) {
        skipped.push({ sourceProductId, reason: match.reason })
        continue
      }
      if (reviewSafeRun && !match.product && !authorizedCreateIds.has(sourceProductId)) {
        skipped.push({
          sourceProductId,
          reason: 'La referencia de catálogo dejó de estar disponible; requiere revisión antes de crear un producto',
        })
        continue
      }

      const suggestion = suggestCatalogMapping({
        ...item,
        name: item.name,
        brand: item.brand,
        source_category: item.sourceCategory,
      })
      if (match.product) {
        const existingOffer = match.product.offers?.find((offer) => offer.supermarket === 'Carrefour')
        if (existingOffer) {
          const nextListPrice = Number(item.listPrice) > Number(item.price) ? Number(item.listPrice) : null
          const priceChanged = !sameMoneyValue(existingOffer.cash_price, item.price)
          const listPriceChanged = (Number(existingOffer.list_price) || null) !== nextListPrice
          const identityChanged = String(existingOffer.source_product_id || '') !== sourceProductId
            || String(existingOffer.source_sku || '') !== String(item.sourceSku || '')
            || String(existingOffer.source_url || '') !== String(item.sourceUrl || '')
          if (priceChanged || listPriceChanged || identityChanged) {
            const { error } = await analysisWriter.from('offers')
              .update({
                cash_price: item.price,
                list_price: nextListPrice,
                source_product_id: sourceProductId,
                source_sku: item.sourceSku,
                source_url: item.sourceUrl,
              })
              .eq('id', existingOffer.id)
            if (error) failImport('No se pudo actualizar la oferta de Carrefour', error.message)
            updatedOfferPrices.push({
              id: existingOffer.id,
              cashPrice: existingOffer.cash_price,
              listPrice: existingOffer.list_price,
              sourceProductId: existingOffer.source_product_id,
              sourceSku: existingOffer.source_sku,
              sourceUrl: existingOffer.source_url,
            })
            if (priceChanged) {
              const historyId = await recordPriceHistory({
                productId: match.product.id,
                offerId: existingOffer.id,
                cashPrice: item.price,
                source: 'carrefour_import',
                scheduleStatusRefresh: false,
                throwOnError: true,
              })
              if (historyId) createdHistoryIds.push(historyId)
            } else {
              invalidateCatalogPageCache()
            }
            existingOffer.cash_price = item.price
            existingOffer.list_price = nextListPrice
            updated.push({ productId: match.product.id, sourceProductId })
          } else {
            unchanged.push({ productId: match.product.id, sourceProductId })
          }
        } else {
          const { data: offer, error } = await analysisWriter.from('offers')
            .insert({
              product_id: match.product.id,
              supermarket: 'Carrefour',
              cash_price: item.price,
              list_price: Number(item.listPrice) > Number(item.price) ? Number(item.listPrice) : null,
              source_product_id: sourceProductId,
              source_sku: item.sourceSku,
              source_url: item.sourceUrl,
            })
            .select('id, supermarket, cash_price, list_price')
            .single()
          if (error) failImport('No se pudo crear la oferta de Carrefour', error.message)
          createdOfferIds.push(offer.id)
          match.product.offers = [...(match.product.offers || []), offer]
          const historyId = await recordPriceHistory({
            productId: match.product.id,
            offerId: offer.id,
            cashPrice: item.price,
            source: 'carrefour_import',
            scheduleStatusRefresh: false,
            throwOnError: true,
          })
          if (historyId) createdHistoryIds.push(historyId)
          updated.push({ productId: match.product.id, sourceProductId })
        }
        continue
      }

      const catalogClassification = resolveCatalogClassification({
        source: 'Carrefour',
        sourceProductId,
        proposedCategory: suggestion?.category,
        proposedSubcategory: suggestion?.subcategory,
        categories: categories || [],
        subcategories: subcategories || [],
        allowWithoutSubcategory: true,
      })
      if (!catalogClassification.valid) {
        skipped.push({ sourceProductId, reason: catalogClassification.reason })
        continue
      }

      const normalizedBrandName = normalizeBrandName(item.brand)
      let brand = normalizedBrandName ? brandCache.get(normalizedBrandName) : null
      if (!brand && normalizedBrandName) {
        brand = (brands || []).find((candidate) => normalizeBrandName(candidate.name) === normalizedBrandName)
      }
      if (!brand && normalizedBrandName) {
        const { data: createdBrand, error: brandError } = await analysisWriter.from('brands')
          .insert({ name: normalizedBrandName })
          .select('id, name')
          .single()
        if (brandError) {
          if (brandError.code !== '23505') failImport('No se pudo crear la marca de Carrefour', brandError.message)
          const { data: existingBrand, error: existingBrandError } = await analysisWriter.from('brands')
            .select('id, name')
            .eq('name', normalizedBrandName)
            .maybeSingle()
          if (existingBrandError || !existingBrand) {
            failImport('No se pudo resolver la marca de Carrefour', existingBrandError?.message || brandError.message)
          }
          brand = existingBrand
        } else {
          brand = createdBrand
          createdBrandIds.push(createdBrand.id)
        }
        brandCache.set(normalizedBrandName, brand)
      }

      const productPayload = {
        name: item.name,
        brand_id: brand?.id || null,
        category_id: catalogClassification.category.id,
        subcategory_id: catalogClassification.subcategory?.id || null,
        image: item.image,
        classification_source: 'automatic',
        classification_confidence: suggestion.confidence,
        source: 'carrefour',
        source_product_id: sourceProductId,
        source_sku: item.sourceSku,
        ean: item.ean,
        source_url: item.sourceUrl,
        source_category: item.sourceCategory,
        source_subcategory: suggestion.subcategory,
      }
      const { data: product, error: productError } = await analysisWriter.from('products')
        .insert(productPayload)
        .select('id, name, source, source_product_id, ean')
        .single()
      if (productError) {
        if (productError.code === '42703' || productError.code === 'PGRST204') {
          failImport('Falta aplicar la migración de metadatos del catálogo externo', productError.message)
        }
        if (productError.code === '23503' || productError.code === '23514') {
          failImport(
            'Clasificación inválida para el producto Carrefour',
            `Carrefour product ${sourceProductId}: ${productError.message}`,
          )
        }
        failImport('No se pudo crear el producto de Carrefour', productError.message)
      }
      createdProductIds.push(product.id)

      const { data: offer, error: offerError } = await analysisWriter.from('offers')
        .insert({
          product_id: product.id,
          supermarket: 'Carrefour',
          cash_price: item.price,
          list_price: Number(item.listPrice) > Number(item.price) ? Number(item.listPrice) : null,
          source_product_id: sourceProductId,
          source_sku: item.sourceSku,
          source_url: item.sourceUrl,
        })
        .select('id, supermarket, cash_price, list_price')
        .single()
      if (offerError) failImport('No se pudo crear la oferta de Carrefour', offerError.message)
      createdOfferIds.push(offer.id)
      const historyId = await recordPriceHistory({
        productId: product.id,
        offerId: offer.id,
        cashPrice: item.price,
        source: 'carrefour_import',
        scheduleStatusRefresh: false,
        throwOnError: true,
      })
      if (historyId) createdHistoryIds.push(historyId)
      imported.push({ productId: product.id, sourceProductId })
      productCache.push({ ...product, offers: [offer] })
    }

    if (imported.length || updated.length || unchanged.length) {
      const { error: supermarketError } = await analysisWriter.from('supermarkets')
        .upsert({ name: 'Carrefour' }, { onConflict: 'name', ignoreDuplicates: true })
      if (supermarketError) failImport('No se pudo habilitar Carrefour en los filtros del catálogo', supermarketError.message)
    }

    const { error: logError } = await analysisWriter.from('price_update_log').insert({
      admin_username: req.admin,
      filters: { source: 'carrefour_import', postal_code: postalCode, batch_id: batchId || null },
      percentage: 0,
      products_updated: imported.length + updated.length,
      changes: [
        ...imported.map((entry) => ({ type: 'carrefour_import', status: 'imported', ...entry })),
        ...updated.map((entry) => ({ type: 'carrefour_import', status: 'updated', ...entry })),
        ...unchanged.map((entry) => ({ type: 'carrefour_import', status: 'unchanged', ...entry })),
        ...skipped.map((entry) => ({ type: 'carrefour_import', status: 'skipped', ...entry })),
      ],
    })
    if (logError) failImport('No se pudo registrar el lote de importación de Carrefour', logError.message)

    for (const productId of new Set([...imported, ...updated].map((entry) => String(entry.productId)))) {
      scheduleRelatedPriceStatusRefresh(productId)
    }

    res.json({
      source: 'carrefour',
      postalCode,
      batchId: batchId || null,
      imported,
      updated,
      unchanged,
      skipped,
      dryRun: false,
      writeSafety: {
        productWritesAllowed: true,
        priceHistoryWritesAllowed: true,
        mutationSurface: 'carrefour_manual_import',
      },
    })
  } catch (error) {
    const hasRecordedMutations = createdHistoryIds.length
      || updatedOfferPrices.length
      || createdOfferIds.length
      || createdProductIds.length
      || createdBrandIds.length
    if (error.importFailure || hasRecordedMutations) {
      const rollbackResults = []
      const runRollbackStage = async (operations) => {
        rollbackResults.push(...await Promise.all(operations))
      }
      await runRollbackStage(
        createdHistoryIds.map((id) => analysisWriter.from('price_history').delete().eq('id', id)),
      )
      await runRollbackStage(
        updatedOfferPrices.map((offer) => analysisWriter.from('offers')
          .update({
            cash_price: offer.cashPrice,
            list_price: offer.listPrice,
            source_product_id: offer.sourceProductId,
            source_sku: offer.sourceSku,
            source_url: offer.sourceUrl,
          })
          .eq('id', offer.id)),
      )
      await runRollbackStage(
        createdOfferIds.map((id) => analysisWriter.from('offers').delete().eq('id', id)),
      )
      await runRollbackStage(
        createdProductIds.map((id) => analysisWriter.from('products').delete().eq('id', id)),
      )
      await runRollbackStage(
        createdBrandIds.map((id) => analysisWriter.from('brands').delete().eq('id', id)),
      )
      const rollbackErrors = rollbackResults.filter((result) => result.error).map((result) => result.error.message)
      if (rollbackErrors.length) {
        console.error('Carrefour import rollback was incomplete', rollbackErrors)
        return res.status(isPriceStatusQueueError(error) ? 503 : 500).json({
          ...(createPriceStatusQueueErrorPayload(error, { rolledBack: false }) || {
            error: error.publicMessage || 'No se pudo completar la importación de Carrefour',
          }),
          detail: error.message,
          rolledBack: false,
          rollbackErrors,
        })
      }
      return res.status(isPriceStatusQueueError(error) ? 503 : 500).json({
        ...(createPriceStatusQueueErrorPayload(error, { rolledBack: true }) || {
          error: error.publicMessage || 'No se pudo completar la importación de Carrefour',
        }),
        detail: error.message,
        rolledBack: true,
      })
    }
    console.error('Error importing Carrefour products', error)
    if (isPriceStatusQueueError(error)) {
      return res.status(503).json(createPriceStatusQueueErrorPayload(error, { rolledBack: true }))
    }
    res.status(502).json({ error: error.message || 'No se pudo importar Carrefour' })
  }
})

app.get('/admin/import/compare/preview', requireAdmin, async (req, res) => {
  try {
    const query = String(req.query.query || '').slice(0, 100)
    const from = Math.max(0, Number(req.query.from || 0))
    const requestedTo = Number.isFinite(Number(req.query.to)) ? Number(req.query.to) : 49
    const to = Math.max(from, requestedTo)
    const [mamiPreview, discoPreview, localProductsResult] = await Promise.all([
      fetchMamiPreview({ query, from, to }),
      fetchDiscoPreviewReport({ query, from, to }),
      readAllProductsForImport('id, name, source, source_product_id, ean, brands(name), offers(id, supermarket, cash_price, list_price)'),
    ])
    const { data: localProducts, error: productsError } = localProductsResult
    if (productsError) return res.status(500).json({ error: 'No se pudo consultar el inventario local' })
    const mamiProducts = findMamiMatches(mamiPreview.products, localProducts || [])
    const comparison = compareCrossSourceProducts(mamiProducts, discoPreview.products)

    res.json({
      sources: ['mami', 'disco'],
      query,
      from,
      to,
      mami: {
        products: mamiProducts,
        discarded: mamiPreview.discarded,
        sourceRead: mamiPreview.sourceRead,
      },
      disco: {
        products: discoPreview.products,
        discarded: discoPreview.discarded,
      },
      comparison,
      dryRun: true,
      writeSafety: comparison.writeSafety,
    })
  } catch (error) {
    console.error('Error fetching cross-source preview', error)
    res.status(502).json({ error: error.message || 'No se pudo comparar Mami y Disco' })
  }
})

app.post('/admin/import/mami/execute', requireAdmin, requireCatalogWritesFor('Mami'), async (req, res) => {
  const createdProductIds = []
  const createdOfferIds = []
  const createdHistoryIds = []
  const createdBrandIds = []
  const updatedOfferPrices = []
  try {
    const items = Array.isArray(req.body?.products) ? req.body.products : []
    if (!items.length) return res.status(400).json({ error: 'Seleccioná al menos un producto' })
    const [{ data: categories, error: categoriesError }, { data: subcategories, error: subcategoriesError }, { data: brands, error: brandsError }, existingProductsResult] = await Promise.all([
      analysisWriter.from('categories').select('id, name'),
      analysisWriter.from('subcategories').select('id, name, category_id'),
      readAllRowsForImport('brands', 'id, name'),
      readAllProductsForImport('id, name, source, source_product_id, ean, brands(name), offers(id, supermarket, cash_price, list_price)'),
    ])
    const { data: existingProducts, error: productsError } = existingProductsResult
    const catalogError = categoriesError || subcategoriesError || brandsError || productsError
    if (catalogError) return res.status(500).json({ error: 'No se pudo consultar el catálogo local', detail: catalogError.message })

    const imported = []
    const updated = []
    const unchanged = []
    const skipped = []
    const brandCache = new Map()
    const seenSourceProductIds = new Set()
    const failImport = (message, detail) => {
      const error = new Error(detail || message)
      error.importFailure = true
      error.publicMessage = message
      throw error
    }
    for (const item of items) {
      assertCatalogWriteAllowed('Mami')
      if (!isValidMamiProduct(item)) {
        skipped.push({ sourceProductId: item.sourceProductId, reason: getMamiInvalidReason(item) || 'Producto inválido' })
        continue
      }
      const catalogMapping = suggestCatalogMapping({
        ...item,
        name: item.name,
        brand: item.brand,
        source_category: item.sourceCategory,
        source_subcategory: item.proposedSubcategory,
      })
      const hasManualTaxonomy = ['manual', 'manual_override'].includes(item.mappingStatus)
      const proposedCategory = hasManualTaxonomy
        ? item.proposedCategory
        : catalogMapping.status === 'determined' ? catalogMapping.category : null
      const proposedSubcategory = hasManualTaxonomy
        ? item.proposedSubcategory
        : catalogMapping.status === 'determined' ? catalogMapping.subcategory : null
      const sourceProductId = String(item.sourceProductId || '').trim()
      if (sourceProductId && seenSourceProductIds.has(sourceProductId)) {
        skipped.push({ sourceProductId, reason: 'Producto repetido en la selección' })
        continue
      }
      const existingBySourceId = sourceProductId
        ? (existingProducts || []).find((candidate) => (
          String(candidate.source_product_id || '') === sourceProductId
          && (candidate.source === 'mami' || (!candidate.source && candidate.offers?.some((offer) => offer.supermarket === 'Mami')))
        ))
        : null
      const existingByEan = item.ean ? (existingProducts || []).find((candidate) => String(candidate.ean || '') === String(item.ean)) : null
      const existingByCrossSourceName = findCrossSourceProductMatch(item, existingProducts, 'mami')
      const existing = existingBySourceId || existingByEan || existingByCrossSourceName
      if (existing) {
        if (sourceProductId) seenSourceProductIds.add(sourceProductId)
        const existingOffer = existing.offers?.find((offer) => offer.supermarket === 'Mami')
        const priceReview = getPriceChangeReviewResult(
          item.price,
          existingOffer ? [existingOffer] : existing.offers || [],
        )
        if (priceReview) {
          skipped.push({
            sourceProductId,
            productId: existing.id,
            reason: `Variación de precio ${priceReview.ratio}x requiere revisión`,
            priceReview,
          })
          continue
        }
        if (existingOffer) {
          const sourceListPrice = getRegularListPrice(item, item.price)
          const nextListPrice = sourceListPrice === undefined ? existingOffer.list_price : sourceListPrice
          const priceChanged = !sameMoneyValue(existingOffer.cash_price, item.price)
          const listPriceChanged = sourceListPrice !== undefined
            && !sameMoneyValue(existingOffer.list_price, nextListPrice)
          if (priceChanged || listPriceChanged) {
            assertCatalogWriteAllowed('Mami')
            const { error } = await analysisWriter.from('offers')
              .update({ cash_price: item.price, list_price: nextListPrice })
              .eq('id', existingOffer.id)
            if (error) failImport('No se pudo actualizar el precio de Mami', error.message)
            updatedOfferPrices.push({
              id: existingOffer.id,
              cashPrice: existingOffer.cash_price,
              listPrice: existingOffer.list_price,
            })
            if (priceChanged) {
              const historyId = await recordPriceHistory({ productId: existing.id, offerId: existingOffer.id, cashPrice: item.price, source: 'mami_import', throwOnError: true })
              if (historyId) createdHistoryIds.push(historyId)
            }
            existingOffer.cash_price = item.price
            existingOffer.list_price = nextListPrice
            updated.push({ productId: existing.id, sourceProductId })
          } else {
            unchanged.push({ productId: existing.id, sourceProductId })
          }
        } else {
          assertCatalogWriteAllowed('Mami')
          const nextListPrice = getRegularListPrice(item, item.price) ?? null
          const { data: offer, error } = await analysisWriter.from('offers').insert({
            product_id: existing.id,
            supermarket: 'Mami',
            cash_price: item.price,
            list_price: nextListPrice,
          }).select('id, supermarket, cash_price, list_price').single()
          if (error) failImport('No se pudo crear la oferta de Mami', error.message)
          createdOfferIds.push(offer.id)
          existing.offers = [...(existing.offers || []), offer]
          const historyId = await recordPriceHistory({ productId: existing.id, offerId: offer.id, cashPrice: item.price, source: 'mami_import', throwOnError: true })
          if (historyId) createdHistoryIds.push(historyId)
          updated.push({ productId: existing.id, sourceProductId })
        }
        continue
      }
      if (seenSourceProductIds.has(sourceProductId)) {
        skipped.push({ sourceProductId, reason: 'Producto repetido en la selección' })
        continue
      }
      const catalogClassification = resolveCatalogClassification({
        source: 'Mami',
        sourceProductId,
        proposedCategory,
        proposedSubcategory,
        categories: categories || [],
        subcategories: subcategories || [],
        allowWithoutSubcategory: true,
      })
      if (!catalogClassification.valid) {
        skipped.push({ sourceProductId, reason: catalogClassification.reason })
        continue
      }
      seenSourceProductIds.add(sourceProductId)
      const normalizedBrandName = normalizeBrandName(item.brand)
      let brand = normalizedBrandName ? brandCache.get(normalizedBrandName) : null
      if (!brand && normalizedBrandName) brand = (brands || []).find((candidate) => normalizeBrandName(candidate.name) === normalizedBrandName)
      if (!brand && normalizedBrandName) {
        assertCatalogWriteAllowed('Mami')
        const { data: createdBrand, error: brandError } = await analysisWriter.from('brands').insert({ name: normalizedBrandName }).select('id, name').single()
        if (brandError) {
          if (brandError.code !== '23505') failImport('No se pudo crear la marca', brandError.message)
          const { data: existingBrand, error: existingBrandError } = await analysisWriter.from('brands').select('id, name').eq('name', normalizedBrandName).maybeSingle()
          if (existingBrandError || !existingBrand) failImport('No se pudo resolver la marca de Mami', existingBrandError?.message || brandError.message)
          brand = existingBrand
        } else {
          brand = createdBrand
          createdBrandIds.push(createdBrand.id)
        }
        brandCache.set(normalizedBrandName, brand)
      }
      const productPayload = {
        name: item.name,
        brand_id: brand?.id || null,
        category_id: catalogClassification.category.id,
        subcategory_id: catalogClassification.subcategory?.id || null,
        image: item.image || null,
        classification_source: hasManualTaxonomy ? 'manual' : 'automatic',
        classification_confidence: hasManualTaxonomy ? 'manual' : catalogMapping.confidence,
        source: 'mami',
        source_product_id: sourceProductId,
        source_sku: item.sourceSku || null,
        ean: item.ean || null,
        source_url: item.sourceUrl || null,
        source_category: item.sourceCategory || null,
        source_subcategory: proposedSubcategory || null,
      }
      assertCatalogWriteAllowed('Mami')
      let { data: product, error: productError } = await analysisWriter.from('products').insert(productPayload).select().single()
      if (productError?.code === '42703' || productError?.code === 'PGRST204') {
        ({ data: product, error: productError } = await analysisWriter.from('products').insert({ ...productPayload, source: undefined, source_product_id: undefined, source_sku: undefined, ean: undefined, source_url: undefined, source_category: undefined, source_subcategory: undefined }).select().single())
      }
      if (productError) {
        if (productError.code === '23503' || productError.code === '23514') {
          failImport(
            'Clasificación inválida para el producto Mami',
            `Mami product ${sourceProductId}: ${productError.message}`,
          )
        }
        failImport('No se pudo crear el producto de Mami', productError.message)
      }
      createdProductIds.push(product.id)
      assertCatalogWriteAllowed('Mami')
      const nextListPrice = getRegularListPrice(item, item.price) ?? null
      const { data: offer, error: offerError } = await analysisWriter.from('offers').insert({
        product_id: product.id,
        supermarket: 'Mami',
        cash_price: item.price,
        list_price: nextListPrice,
      }).select('id, supermarket, cash_price, list_price').single()
      if (offerError) failImport('Producto creado, pero no se pudo crear su oferta', offerError.message)
      createdOfferIds.push(offer.id)
      const historyId = await recordPriceHistory({ productId: product.id, offerId: offer.id, cashPrice: item.price, source: 'mami_import', throwOnError: true })
      if (historyId) createdHistoryIds.push(historyId)
      imported.push({ productId: product.id, sourceProductId })
      existingProducts.push({ ...product, offers: [offer] })
    }
    const { error: logError } = await analysisWriter.from('price_update_log').insert({
      admin_username: req.admin,
      filters: { source: 'mami_import', query: String(req.body?.query || '').trim() || null },
      percentage: 0,
      products_updated: imported.length + updated.length,
      changes: [
        ...imported.map((entry) => ({ type: 'mami_import', status: 'imported', ...entry })),
        ...updated.map((entry) => ({ type: 'mami_import', status: 'updated', ...entry })),
        ...unchanged.map((entry) => ({ type: 'mami_import', status: 'unchanged', ...entry })),
        ...skipped.map((entry) => ({ type: 'mami_import', status: 'skipped', ...entry })),
      ],
    })

    if (logError) console.error('Error recording Mami import update', logError)
    invalidateCatalogPageCache()
    res.json({ source: 'mami', imported, updated, unchanged, skipped, dryRun: false, writeSafety: { productWritesAllowed: true, priceHistoryWritesAllowed: true, mutationSurface: 'mami_import' } })
  } catch (error) {
    if (error.importFailure
      || error.code === 'catalog_maintenance'
      || createdHistoryIds.length
      || updatedOfferPrices.length
      || createdOfferIds.length
      || createdProductIds.length
      || createdBrandIds.length) {
      const rollbackErrors = []
      const rollbackStage = async (operations) => {
        const results = await Promise.all(operations.map(async (operation) => {
          try {
            return await operation
          } catch (rollbackError) {
            return { error: rollbackError }
          }
        }))
        rollbackErrors.push(...results.filter((result) => result?.error).map((result) => result.error.message || String(result.error)))
      }
      await rollbackStage(createdHistoryIds.map((id) => analysisWriter.from('price_history').delete().eq('id', id)))
      await rollbackStage(createdOfferIds.map((id) => analysisWriter.from('offers').delete().eq('id', id)))
      await rollbackStage(updatedOfferPrices.map((offer) => analysisWriter.from('offers')
        .update({ cash_price: offer.cashPrice, list_price: offer.listPrice })
        .eq('id', offer.id)))
      await rollbackStage(createdProductIds.map((id) => analysisWriter.from('products').delete().eq('id', id)))
      await rollbackStage(createdBrandIds.map((id) => analysisWriter.from('brands').delete().eq('id', id)))
      if (rollbackErrors.length) console.error('Mami import rollback was incomplete', rollbackErrors)
      const queueCapacityPayload = createPriceStatusQueueErrorPayload(error, {
        rolledBack: rollbackErrors.length === 0,
      })
      return res.status(error.code === 'catalog_maintenance' || queueCapacityPayload ? 503 : 500).json({
        ...(error.code === 'catalog_maintenance' ? { code: error.code, blockedSupermarkets: error.blockedSupermarkets } : {}),
        ...(queueCapacityPayload || {
          error: error.publicMessage || 'No se pudieron importar los productos de Mami',
        }),
        detail: error.message,
        rolledBack: rollbackErrors.length === 0,
        rollbackErrors,
      })
    }
    console.error('Error importing Mami products', error)
    if (isPriceStatusQueueError(error)) {
      return res.status(503).json(createPriceStatusQueueErrorPayload(error, { rolledBack: true }))
    }
    return res.status(500).json({ error: 'No se pudieron importar los productos de Mami', detail: error.message })
  }
})

app.post('/admin/import/mami/update-prices', requireAdmin, requireCatalogWritesFor('Mami'), async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({
      code: 'service_role_required',
      error: 'La operación requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.',
    })
  }
  try {
    const result = await syncMamiLowPrices({
      database: supabaseAdmin,
      adminUsername: req.admin,
    })
    invalidateCatalogPageCache()
    res.json({
      checked: result.checked,
      updated: result.updated,
      promotionsUpdated: result.promotionsUpdated.length,
      unchanged: result.unchanged.length,
      skipped: result.skipped,
    })
  } catch (error) {
    console.error('Error repairing low Mami prices', error)
    const maintenanceError = error.code === 'catalog_maintenance' || error.message === 'catalog_maintenance'
    const queueCapacityPayload = createPriceStatusQueueErrorPayload(error)
    const unknownResult = error.resultUnknown === true
    res.status(maintenanceError || unknownResult || queueCapacityPayload ? 503 : 502).json({
      ...(maintenanceError ? { code: 'catalog_maintenance', blockedSupermarkets: error.blockedSupermarkets || ['Mami'] } : {}),
      ...(queueCapacityPayload || {}),
      ...(unknownResult ? {
        code: 'price_sync_result_unknown',
        resultUnknown: true,
        operationId: error.operationId,
      } : error.operationId ? { operationId: error.operationId } : {}),
      error: queueCapacityPayload?.error || (unknownResult
        ? 'No se pudo confirmar el resultado de la sincronización Mami. Verifica el registro y las ofertas antes de reintentar.'
        : 'No se pudieron verificar los precios bajos de Mami'),
      detail: error.message,
    })
  }
})

app.post('/admin/import/mami', requireAdmin, requireCatalogWritesFor('Mami'), (req, res) => {
  res.status(403).json({
    source: mamiSource,
    dryRun: true,
    writeSafety: {
      productWritesAllowed: false,
      priceHistoryWritesAllowed: false,
      mutationSurface: 'preview_only',
      reason: 'Mami import is locked to simulation-only preview and must never perform product or price_history writes',
    },
    error: 'La importación de Mami está bloqueada en modo simulación. Usa /admin/import/mami/preview para comparar sin escribir.',
  })
})

app.post('/admin/import/disco', requireAdmin, requireCatalogWritesFor('Disco'), async (req, res) => {
  const createdProductIds = []
  const createdOfferIds = []
  const createdHistoryIds = []
  const createdBrandIds = []
  const updatedOfferPrices = []
  const failImport = (message, detail) => {
    const error = new Error(detail || message)
    error.importFailure = true
    error.publicMessage = message
    throw error
  }
  try {
    const items = Array.isArray(req.body?.products) ? req.body.products : []
    if (!items.length) return res.status(400).json({ error: 'Seleccioná al menos un producto' })
    const [{ data: categories, error: categoriesError }, { data: subcategories, error: subcategoriesError }, brandsResult, existingProductsResult, taxonomyDecisionsResult] = await Promise.all([
      analysisWriter.from('categories').select('id, name'),
      analysisWriter.from('subcategories').select('id, name, category_id'),
      readAllRowsForImport('brands', 'id, name'),
      readAllProductsForImport('id, name, source, source_product_id, ean, category_id, subcategory_id, classification_source, classification_confidence, brands(name), categories(name), subcategories(name, category_id), offers(id, supermarket, cash_price, list_price)'),
      readAllRowsForImport('catalog_taxonomy_review_decisions', 'product_id, status'),
    ])
    const { data: brands, error: brandsError } = brandsResult
    const { data: existingProducts, error: productsError } = existingProductsResult
    const { data: taxonomyDecisions, error: taxonomyDecisionsError } = taxonomyDecisionsResult
    const catalogError = categoriesError || subcategoriesError || brandsError || productsError || taxonomyDecisionsError
    if (catalogError) {
      console.error('Error loading catalog for Disco import', catalogError)
      return res.status(500).json({ error: 'No se pudo consultar el catálogo local', detail: catalogError.message })
    }
    const taxonomyExamples = buildCatalogTaxonomyExamples(existingProducts || [], taxonomyDecisions || [])
    const imported = []
    const skipped = []
    const brandCache = new Map()
    const seenSourceProductIds = new Set()
    const updated = []
    const unchanged = []
    for (const item of items) {
      assertCatalogWriteAllowed('Disco')
      if (!isValidDiscoProduct(item)) {
        skipped.push({ sourceProductId: item.sourceProductId, reason: 'Producto inválido o sin precio válido' })
        continue
      }
      const classification = getDiscoProductClassification(item, taxonomyExamples)
      const proposedCategory = classification.proposedCategory
      const proposedSubcategory = classification.proposedSubcategory
      const sourceProductId = String(item.sourceProductId ?? '').trim()
      const existingBySourceId = sourceProductId
        ? (existingProducts || []).find((candidate) => (
          String(candidate.source_product_id || '') === sourceProductId
          && (candidate.source === 'disco' || (!candidate.source && candidate.offers?.some((offer) => offer.supermarket === 'Disco')))
        ))
        : null
      const existingByEan = item.ean
        ? (existingProducts || []).find((candidate) => String(candidate.ean || '') === String(item.ean))
        : null
      const existingByCrossSourceName = findCrossSourceProductMatch(item, existingProducts, 'disco')
      const existing = existingBySourceId || existingByEan || existingByCrossSourceName
      if (existing) {
        if (seenSourceProductIds.has(sourceProductId)) {
          skipped.push({ sourceProductId: item.sourceProductId, reason: 'Producto repetido en la selección' })
          continue
        }
        seenSourceProductIds.add(sourceProductId)
        const existingOffer = existing.offers?.find((offer) => offer.supermarket === 'Disco')
        const priceReview = getPriceChangeReviewResult(
          item.price,
          existingOffer ? [existingOffer] : existing.offers || [],
        )
        if (priceReview) {
          skipped.push({
            sourceProductId: item.sourceProductId,
            productId: existing.id,
            reason: `Variación de precio ${priceReview.ratio}x requiere revisión`,
            priceReview,
          })
          continue
        }
        if (existingOffer) {
          const sourceListPrice = getRegularListPrice(item, item.price)
          const nextListPrice = sourceListPrice === undefined ? existingOffer.list_price : sourceListPrice
          const priceChanged = !sameMoneyValue(existingOffer.cash_price, item.price)
          const listPriceChanged = sourceListPrice !== undefined
            && !sameMoneyValue(existingOffer.list_price, nextListPrice)
          if (priceChanged || listPriceChanged) {
            assertCatalogWriteAllowed('Disco')
            const { error: offerUpdateError } = await analysisWriter.from('offers')
              .update({ cash_price: item.price, list_price: nextListPrice })
              .eq('id', existingOffer.id)
            if (offerUpdateError) {
              failImport('No se pudo actualizar la oferta de Disco', offerUpdateError.message)
            }
            updatedOfferPrices.push({
              id: existingOffer.id,
              cashPrice: existingOffer.cash_price,
              listPrice: existingOffer.list_price,
            })
            if (priceChanged) {
              const historyId = await recordPriceHistory({ productId: existing.id, offerId: existingOffer.id, cashPrice: item.price, source: 'disco_import', throwOnError: true })
              if (historyId) createdHistoryIds.push(historyId)
            }
            existingOffer.cash_price = item.price
            existingOffer.list_price = nextListPrice
            updated.push({ productId: existing.id, sourceProductId, offerId: existingOffer.id })
          } else {
            unchanged.push({ productId: existing.id, sourceProductId, offerId: existingOffer.id })
          }
        } else {
          assertCatalogWriteAllowed('Disco')
          const nextListPrice = getRegularListPrice(item, item.price) ?? null
          const { data: offer, error: offerError } = await analysisWriter.from('offers').insert({
            product_id: existing.id,
            supermarket: 'Disco',
            cash_price: item.price,
            list_price: nextListPrice,
          }).select().single()
          if (offerError) {
            failImport('No se pudo crear la oferta de Disco', offerError.message)
          }
          createdOfferIds.push(offer.id)
          const historyId = await recordPriceHistory({ productId: existing.id, offerId: offer.id, cashPrice: item.price, source: 'disco_import', throwOnError: true })
          if (historyId) createdHistoryIds.push(historyId)
          existing.offers = [...(existing.offers || []), offer]
          updated.push({ productId: existing.id, sourceProductId, offerId: offer.id })
        }
        continue
      }
      if (seenSourceProductIds.has(sourceProductId)) {
        skipped.push({ sourceProductId: item.sourceProductId, reason: 'Producto repetido en la selección' })
        continue
      }
      const catalogClassification = resolveCatalogClassification({
        source: 'Disco',
        sourceProductId,
        proposedCategory,
        proposedSubcategory,
        categories: categories || [],
        subcategories: subcategories || [],
        allowWithoutSubcategory: true,
      })
      if (!catalogClassification.valid) {
        skipped.push({ sourceProductId: item.sourceProductId, reason: catalogClassification.reason })
        continue
      }
      if (sourceProductId) {
        seenSourceProductIds.add(sourceProductId)
      }
      const normalizedBrandName = normalizeBrandName(item.brand)
      let brand = normalizedBrandName ? brandCache.get(normalizedBrandName) : null
      if (!brand) {
        brand = (brands || []).find((candidate) => normalizeBrandName(candidate.name) === normalizedBrandName)
      }
      if (!brand && normalizedBrandName) {
        try {
          assertCatalogWriteAllowed('Disco')
          const { data: createdBrand, error: brandError } = await analysisWriter.from('brands').insert({ name: normalizedBrandName }).select('id, name').single()
          if (brandError) {
            if (brandError.code === '23505' || brandError.code === '23503') {
              const { data: refreshedBrands, error: refreshError } = await analysisWriter.from('brands').select('id, name')
              if (refreshError) throw refreshError
              brand = (refreshedBrands || []).find((candidate) => normalizeBrandName(candidate.name) === normalizedBrandName)
              if (!brand) {
                throw brandError
              }
            } else {
              throw brandError
            }
          } else {
            brand = createdBrand
            createdBrandIds.push(createdBrand.id)
            brands.push(brand)
            brandCache.set(normalizedBrandName, brand)
          }
        } catch (error) {
          console.error('Error creating/updating brand during Disco import', error)
          failImport('No se pudo crear la marca', error.message)
        }
      }
      if (brand && normalizedBrandName) {
        brandCache.set(normalizedBrandName, brand)
      }
      const productPayload = {
        name: item.name,
        brand_id: brand?.id || null,
        category_id: catalogClassification.category.id,
        subcategory_id: catalogClassification.subcategory?.id || null,
        image: item.image || null,
        ...buildDiscoProductTaxonomyFields(item, classification),
      }
      const externalProductFields = {
        source: 'disco',
        source_product_id: String(item.sourceProductId),
        source_sku: item.sourceSku || null,
        ean: item.ean || null,
        source_url: item.sourceUrl || null,
      }
      assertCatalogWriteAllowed('Disco')
      let { data: product, error: productError } = await analysisWriter
        .from('products')
        .insert({ ...productPayload, ...externalProductFields })
        .select()
        .single()
      if (productError?.code === '42703' || productError?.code === 'PGRST204') {
        ({ data: product, error: productError } = await analysisWriter
          .from('products')
          .insert(productPayload)
          .select()
          .single())
      }
      if (productError) {
        console.error('Error creating imported Disco product', productError)
        const detail = productError.code === '23503' || productError.code === '23514'
          ? `Disco product ${sourceProductId}: ${productError.message}`
          : productError.message
        failImport(
          productError.code === '23503' || productError.code === '23514'
            ? 'Clasificación inválida para el producto Disco'
            : 'No se pudo crear el producto',
          detail,
        )
      }
      createdProductIds.push(product.id)
      assertCatalogWriteAllowed('Disco')
      const nextListPrice = getRegularListPrice(item, item.price) ?? null
      const { data: offer, error: offerError } = await analysisWriter.from('offers').insert({
        product_id: product.id,
        supermarket: 'Disco',
        cash_price: item.price,
        list_price: nextListPrice,
      }).select().single()
      if (offerError) {
        console.error('Error creating imported Disco offer', offerError)
        failImport('Producto creado, pero no se pudo crear su oferta', offerError.message)
      }
      createdOfferIds.push(offer.id)
      const historyId = await recordPriceHistory({ productId: product.id, offerId: offer.id, cashPrice: item.price, source: 'disco_import', throwOnError: true })
      if (historyId) createdHistoryIds.push(historyId)
      imported.push({ productId: product.id, sourceProductId: item.sourceProductId })
      existingProducts.push({ ...product, offers: [offer] })
    }
    invalidateCatalogPageCache()
    res.json({ imported, updated, unchanged, skipped })
  } catch (error) {
    console.error('Error importing Disco products', error)
    const rollbackErrors = []
    const rollbackStage = async (operations) => {
      const results = await Promise.all(operations.map(async (operation) => {
        try {
          return await operation
        } catch (rollbackError) {
          return { error: rollbackError }
        }
      }))
      rollbackErrors.push(...results.filter((result) => result?.error).map((result) => result.error.message || String(result.error)))
    }
    if (error.importFailure || createdHistoryIds.length || updatedOfferPrices.length || createdOfferIds.length || createdProductIds.length || createdBrandIds.length) {
      await rollbackStage(createdHistoryIds.map((id) => analysisWriter.from('price_history').delete().eq('id', id)))
      await rollbackStage(updatedOfferPrices.map((offer) => analysisWriter.from('offers')
        .update({ cash_price: offer.cashPrice, list_price: offer.listPrice })
        .eq('id', offer.id)))
      await rollbackStage(createdOfferIds.map((id) => analysisWriter.from('offers').delete().eq('id', id)))
      await rollbackStage(createdProductIds.map((id) => analysisWriter.from('products').delete().eq('id', id)))
      await rollbackStage(createdBrandIds.map((id) => analysisWriter.from('brands').delete().eq('id', id)))
    }
    if (rollbackErrors.length) console.error('Disco import rollback was incomplete', rollbackErrors)
    const queueCapacityPayload = createPriceStatusQueueErrorPayload(error, {
      rolledBack: rollbackErrors.length === 0,
    })
    res.status(error.code === 'catalog_maintenance' || queueCapacityPayload ? 503 : 500).json({
      ...(error.code === 'catalog_maintenance' ? { code: error.code, blockedSupermarkets: error.blockedSupermarkets } : {}),
      ...(queueCapacityPayload || {
        error: error.publicMessage || 'No se pudieron importar los productos seleccionados',
      }),
      detail: error.message,
      ...(error.importFailure || createdHistoryIds.length || updatedOfferPrices.length || createdOfferIds.length || createdProductIds.length || createdBrandIds.length
        ? { rolledBack: rollbackErrors.length === 0, rollbackErrors }
        : {}),
    })
  }
})

app.post('/admin/import/disco/update-prices', requireAdmin, requireCatalogWritesFor('Disco'), async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({
        code: 'service_role_required',
        error: 'La operación requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.',
      })
    }
    const result = await syncDiscoPrices({
      database: supabaseAdmin,
      onCatalogChange: invalidateCatalogPageCache,
      adminUsername: req.admin,
      maxCurrentPrice: req.body?.onlyLowPrices ? 1000 : null,
      minCurrentPrice: req.body?.onlyHighPrices ? 50000 : null,
    })
    res.json({
      updated: result.updated.length,
      promotionsUpdated: result.promotionsUpdated.length,
      unchanged: result.unchanged.length,
      unavailable: result.unavailable,
      suspicious: result.suspicious,
    })
  } catch (error) {
    console.error('Error updating Disco prices', error)
    const maintenanceError = error.code === 'catalog_maintenance' || error.message === 'catalog_maintenance'
    const queueCapacityPayload = createPriceStatusQueueErrorPayload(error)
    const unknownResult = error.resultUnknown === true
    res.status(maintenanceError || unknownResult || queueCapacityPayload ? 503 : 502).json({
      ...(maintenanceError ? { code: 'catalog_maintenance', blockedSupermarkets: error.blockedSupermarkets || ['Disco'] } : {}),
      ...(queueCapacityPayload || {}),
      ...(unknownResult ? {
        code: 'price_sync_result_unknown',
        resultUnknown: true,
        operationId: error.operationId,
      } : error.operationId ? { operationId: error.operationId } : {}),
      error: queueCapacityPayload?.error || (unknownResult
        ? 'No se pudo confirmar el resultado de la sincronización Disco. Verifica el registro y las ofertas antes de reintentar.'
        : 'No se pudieron actualizar los precios de Disco'),
      detail: error.message,
    })
  }
})

app.post('/admin/import/carrefour/sync', requireAdmin, async (req, res) => {
  try {
    const postalCode = normalizePostalCode(
      req.body?.postalCode || process.env.CARREFOUR_SYNC_POSTAL_CODE || '5186',
    )
    if (!postalCode) return res.status(400).json({ error: 'Ingresá un código postal argentino válido' })
    const result = await syncCarrefourPrices({
      database: supabaseAdmin,
      postalCode,
      onCatalogChange: invalidateCatalogPageCache,
      maxOffersPerRun: carrefourSyncMaxOffersPerRun,
      adminUsername: req.admin,
    })
    for (const entry of result.updated) {
      if (entry.previousCashPrice !== entry.updatedCashPrice) {
        scheduleRelatedPriceStatusRefresh(entry.productId)
      }
    }
    res.json({
      source: 'carrefour',
      postalCode,
      checked: result.checked,
      updated: result.updated,
      unchanged: result.unchanged.length,
      unavailable: result.unavailable,
      suspicious: result.suspicious,
      identityMismatch: result.identityMismatch,
      needsReview: result.needsReview,
      errors: result.errors,
      batchLimit: result.batchLimit,
      nextOfferId: result.nextOfferId,
      wrapped: result.wrapped,
      writesPerformed: result.updated.length > 0,
    })
  } catch (error) {
    console.error('Error synchronizing Carrefour prices', error)
    if (isPriceStatusQueueError(error)) {
      return res.status(503).json(createPriceStatusQueueErrorPayload(error, { rolledBack: null }))
    }
    if (error.operationId) {
      return res.status(error.resultUnknown ? 503 : 502).json({
        code: error.resultUnknown ? 'price_sync_result_unknown' : 'carrefour_sync_failed',
        ...(error.resultUnknown ? { resultUnknown: true } : {}),
        operationId: error.operationId,
        partialWriteState: error.resultUnknown ? 'unknown' : 'rolled_back',
        error: error.resultUnknown
          ? 'No se pudo confirmar el resultado de la sincronización Carrefour. Verifica las ofertas y el registro antes de reintentar.'
          : 'La sincronización Carrefour fue rechazada y sus cambios transaccionales se revirtieron.',
        detail: error.message,
      })
    }
    res.status(502).json({ error: error.message || 'No se pudieron sincronizar los precios de Carrefour' })
  }
})

app.get('/admin/import/disco/sync-status', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('price_update_log')
      .select('updated_at, products_updated, changes, filters')
      .eq('filters->>source', 'disco_sync')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw error
    res.json({
      lastSyncAt: data?.updated_at || null,
      updated: data?.products_updated || 0,
      changes: Array.isArray(data?.changes) ? data.changes.length : 0,
      suspicious: Array.isArray(data?.filters?.suspicious) ? data.filters.suspicious : [],
    })
  } catch (error) {
    console.error('Error fetching Disco sync status', error)
    res.status(500).json({ error: 'No se pudo consultar el estado de sincronización' })
  }
})

app.get('/admin/import/disco/import-status', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('price_update_log')
      .select('updated_at, products_updated, filters, changes')
      .eq('filters->>source', 'disco_public_search')
      .order('updated_at', { ascending: false })
      .limit(50)
    if (error) throw error
    const logs = data || []
    const totals = logs.reduce((summary, log) => {
      const change = Array.isArray(log.changes) ? log.changes[0] || {} : {}
      summary.imported += Number(change.imported || 0)
      summary.updated += Number(change.updated || 0)
      summary.discarded += Number(change.discarded || 0)
      return summary
    }, { imported: 0, updated: 0, discarded: 0 })
    res.json({ searches: logs.length, lastSearchAt: logs[0]?.updated_at || null, totals, logs })
  } catch (error) {
    console.error('Error fetching Disco import status', error)
    res.status(500).json({ error: 'No se pudo consultar el estado de importación' })
  }
})

app.put('/products/:id/classification', requireAdmin, requireProductCatalogWrite, async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'La edición de productos requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
    }
    const { id } = req.params
    const { subcategory_id } = req.body || {}
    if (!subcategory_id) return res.status(400).json({ error: 'subcategory_id is required' })
    if (!isCatalogUuid(subcategory_id)) return res.status(400).json({ error: 'Invalid subcategory_id' })
    const { data: previousProduct, error: previousError } = await supabaseAdmin
      .from('products')
      .select('category_id, subcategory_id')
      .eq('id', id)
      .maybeSingle()
    if (previousError) throw previousError
    if (!previousProduct) return res.status(404).json({ error: 'Product not found' })
    const { data, error } = await supabaseAdmin.rpc('update_catalog_product_classification', {
      p_product_id: Number(id),
      p_subcategory_id: subcategory_id,
    })
    if (error) {
      console.error('Error updating product classification', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      if (error.code === '23503' || error.code === '23514') {
        return res.status(409).json({ error: 'La clasificación cambió durante la operación; volvé a intentarlo.' })
      }
      return res.status(500).json({ error: 'Error updating product classification' })
    }
    if (data?.status === 'not_found') return res.status(404).json({ error: 'Product not found' })
    if (data?.status === 'subcategory_not_found') return res.status(400).json({ error: 'Subcategory not found' })
    if (data?.status !== 'updated' || !data.product) {
      console.error('Unexpected update_catalog_product_classification response', data)
      return res.status(500).json({ error: 'Error updating product classification' })
    }
    invalidateCatalogPageCache()
    scheduleRelatedPriceStatusRefresh(id, true, previousProduct)
    res.json(data.product)
  } catch (error) {
    console.error('Error updating product classification', error)
    const capacityError = createPriceStatusQueueErrorPayload(error, { rolledBack: true })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

function invalidateCatalogPageCache() {
  catalogPageCache.clear()
  catalogTaxonomyReviewCache = null
}

async function recordPriceHistory({
  productId,
  offerId,
  cashPrice,
  source = 'admin',
  scheduleStatusRefresh = true,
  throwOnError = false,
}) {
  const price = Number(cashPrice)
  if (!productId || !offerId || !Number.isFinite(price) || price <= 0) {
    const error = new TypeError('Price history requires a product, offer, and positive price')
    if (throwOnError) throw error
    console.error(error.message)
    return null
  }

  let historyInsert = analysisWriter.from('price_history').insert({
    product_id: productId,
    offer_id: offerId,
    cash_price: price,
    source,
  })
  if (throwOnError) historyInsert = historyInsert.select('id').single()
  const { data, error } = await historyInsert
  if (error) {
    console.error('Error recording price history', error)
    if (throwOnError || isPriceStatusQueueError(error)) throw error
  }
  else {
    invalidateCatalogPageCache()
    if (scheduleStatusRefresh) scheduleRelatedPriceStatusRefresh(productId)
  }
  return data?.id || null
}

async function importDiscoSearchResults(search, database = supabaseAdmin, adminUsername = 'admin_import') {
  requireServiceRoleDatabase(database)
  assertCatalogWriteAllowed('Disco')
  const normalizedSearch = String(search || '').trim().toLowerCase()
  if (!normalizedSearch) return { imported: 0, updated: 0 }
  const cachedAt = publicDiscoSearchCache.get(normalizedSearch)
  if (cachedAt && Date.now() - cachedAt < 5 * 60 * 1000) return { imported: 0, updated: 0 }

  publicDiscoSearchCache.set(normalizedSearch, Date.now())
  const previewReport = await fetchDiscoPreviewReport({ query: normalizedSearch, from: 0, to: publicDiscoSearchMaxResults - 1 })
  const preview = previewReport.products
  if (!preview.length && !previewReport.discarded.length) return { imported: 0, updated: 0 }

  const [categoriesResult, subcategoriesResult, brandsResult, productsResult, taxonomyDecisionsResult] = await Promise.all([
    database.from('categories').select('id, name'),
    database.from('subcategories').select('id, name, category_id'),
    database.from('brands').select('id, name'),
    readAllRowsForImport('products', 'id, name, source, source_product_id, ean, category_id, subcategory_id, classification_source, classification_confidence, brands(name), categories(name), subcategories(name, category_id), offers(id, supermarket, cash_price, list_price)', database),
    readAllRowsForImport('catalog_taxonomy_review_decisions', 'product_id, status', database),
  ])
  const { data: categories } = categoriesResult
  const { data: subcategories } = subcategoriesResult
  const { data: brands } = brandsResult
  const { data: existingProducts } = productsResult
  if (categoriesResult.error || subcategoriesResult.error || brandsResult.error
    || productsResult.error || taxonomyDecisionsResult.error) {
    throw categoriesResult.error || subcategoriesResult.error || brandsResult.error
      || productsResult.error || taxonomyDecisionsResult.error
  }
  const taxonomyExamples = buildCatalogTaxonomyExamples(existingProducts || [], taxonomyDecisionsResult.data || [])
  const productsBySource = new Map((existingProducts || []).map((product) => [String(product.source_product_id || ''), product]))
  const productsByEan = new Map((existingProducts || []).filter((product) => product.ean).map((product) => [String(product.ean), product]))
  const brandCache = new Map((brands || []).map((brand) => [normalizeBrandName(brand.name), brand]))
  const existingOfferIds = (existingProducts || [])
    .flatMap((product) => (product.offers || []).map((offer) => offer.id))
    .filter(Boolean)
  const latestHistoryByOffer = new Map()
  if (existingOfferIds.length) {
    const { data: latestHistory, error: historyError } = await database
      .from('price_history')
      .select('offer_id, source, observed_at')
      .in('offer_id', existingOfferIds)
      .order('observed_at', { ascending: false })
    if (historyError) throw historyError
    for (const point of latestHistory || []) {
      if (!latestHistoryByOffer.has(String(point.offer_id))) latestHistoryByOffer.set(String(point.offer_id), point)
    }
  }
  let imported = 0
  let updated = 0

  for (const item of preview) {
    const existing = productsBySource.get(String(item.sourceProductId))
      || (item.ean && productsByEan.get(String(item.ean)))
      || findCrossSourceProductMatch(item, existingProducts, 'disco')
    const existingOffer = existing?.offers?.find((offer) => offer.supermarket === 'Disco')
    if (existing && existingOffer) {
      const sourceListPrice = getRegularListPrice(item, item.price)
      const observedListPrice = sourceListPrice === undefined ? existingOffer.list_price : sourceListPrice
      const nextListPrice = observedListPrice != null && Number(observedListPrice) <= Number(item.price)
        ? null
        : observedListPrice
      const priceChanged = !sameMoneyValue(existingOffer.cash_price, item.price)
      const listPriceChanged = !sameMoneyValue(existingOffer.list_price, nextListPrice)
      if (priceChanged || listPriceChanged) {
        const latestHistory = latestHistoryByOffer.get(String(existingOffer.id))
        const hasManualOverride = ['admin', 'admin_edit', 'bulk_admin'].includes(latestHistory?.source)
        if (hasManualOverride) continue
        const { error } = await database.from('offers')
          .update({ cash_price: item.price, list_price: nextListPrice })
          .eq('id', existingOffer.id)
        if (isPriceStatusQueueError(error)) throw error
        if (error) throw error
        if (priceChanged) {
          await recordPriceHistory({ productId: existing.id, offerId: existingOffer.id, cashPrice: item.price, source: 'disco_public_search' })
        }
        existingOffer.cash_price = item.price
        existingOffer.list_price = nextListPrice
        updated++
      }
      continue
    }
    if (existing && !existingOffer) {
      const nextListPrice = getRegularListPrice(item, item.price) ?? null
      const { data: offer, error } = await database.from('offers').insert({
        product_id: existing.id,
        supermarket: 'Disco',
        cash_price: item.price,
        list_price: nextListPrice,
      }).select('id').single()
      if (isPriceStatusQueueError(error)) throw error
      if (error) throw error
      await recordPriceHistory({ productId: existing.id, offerId: offer.id, cashPrice: item.price, source: 'disco_public_search' })
      existing.offers = [...(existing.offers || []), {
        id: offer.id,
        supermarket: 'Disco',
        cash_price: item.price,
        list_price: nextListPrice,
      }]
      updated++
      continue
    }
    const classification = getDiscoProductClassification(item, taxonomyExamples)
    if (!classification.proposedCategory) continue
    const catalogClassification = resolveCatalogClassification({
      source: 'Disco',
      sourceProductId: item.sourceProductId,
      proposedCategory: classification.proposedCategory,
      proposedSubcategory: classification.proposedSubcategory,
      categories: categories || [],
      subcategories: subcategories || [],
      allowWithoutSubcategory: true,
    })
    if (!catalogClassification.valid) {
      console.error('Skipping invalid Disco product classification:', catalogClassification.reason)
      continue
    }

    const brandName = normalizeBrandName(item.brand)
    let brand = brandName ? brandCache.get(brandName) : null
    if (!brand && brandName) {
      const { data: createdBrand, error: brandError } = await database.from('brands').insert({ name: String(item.brand).trim() }).select('id, name').single()
      if (brandError) {
        if (isPriceStatusQueueError(brandError)) throw brandError
        continue
      }
      brand = createdBrand
      brandCache.set(brandName, brand)
    }
    const { data: product, error: productError } = await database.from('products').insert({
      name: item.name,
      brand_id: brand?.id || null,
      category_id: catalogClassification.category.id,
      subcategory_id: catalogClassification.subcategory?.id || null,
      image: item.image || null,
      source: 'disco',
      source_product_id: String(item.sourceProductId),
      source_sku: item.sourceSku || null,
      ean: item.ean || null,
      source_url: item.sourceUrl || null,
      ...buildDiscoProductTaxonomyFields(item, classification),
    }).select('id').single()
    if (productError) {
      console.error(`Disco public search could not insert product ${item.sourceProductId}:`, productError)
      if (isPriceStatusQueueError(productError)) throw productError
      continue
    }
    const nextListPrice = getRegularListPrice(item, item.price) ?? null
    const { data: offer, error: offerError } = await database.from('offers').insert({
      product_id: product.id,
      supermarket: 'Disco',
      cash_price: item.price,
      list_price: nextListPrice,
    }).select('id').single()
    if (isPriceStatusQueueError(offerError)) throw offerError
    if (offerError) throw offerError
    await recordPriceHistory({ productId: product.id, offerId: offer.id, cashPrice: item.price, source: 'disco_public_search' })
    imported++
  }
  const discardedByReason = previewReport.discarded.reduce((counts, product) => {
    counts[product.reason] = (counts[product.reason] || 0) + 1
    return counts
  }, {})
  const { error: logError } = await database.from('price_update_log').insert({
    admin_username: adminUsername,
    filters: { source: 'disco_public_search', query: normalizedSearch, discarded: discardedByReason },
    percentage: 0,
    products_updated: imported + updated,
    changes: [{ imported, updated, discarded: previewReport.discarded.length }],
  })
  if (isPriceStatusQueueError(logError)) throw logError
  if (logError) console.error('Error recording public Disco search', logError.message)
  if (imported || updated) {
    invalidateCatalogPageCache()
  }
  return { imported, updated, discarded: previewReport.discarded.length }
}

const discoSearchImportHandler = createDiscoSearchImportHandler({
  database: supabaseAdmin,
  importSearchResults: (search, adminUsername) => importDiscoSearchResults(search, supabaseAdmin, adminUsername),
  logger: console,
})

app.post('/admin/import/disco/search', requireAdmin, requireCatalogWritesFor('Disco'), discoSearchImportHandler)

app.get('/products/search', async (req, res) => {
  const search = String(req.query.search || '').trim()
  const requestedLimit = Number(req.query.limit || 20)
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(Math.floor(requestedLimit), 50)
    : 20
  if (search.length < 2 || search.length > 120) {
    return res.status(400).json({ error: 'Ingresa una búsqueda de entre 2 y 120 caracteres.' })
  }

  try {
    const products = await searchCatalogProducts(analysisReader, search, limit)
    return res.json({ data: products, total: products.length, page: 1, limit })
  } catch (error) {
    console.error('Catalog product search failed', error)
    return res.status(503).json({ error: 'No se pudo buscar en el catálogo.' })
  }
})

// GET /products - fetch from Supabase with simple filters + pagination
app.post('/products/disco-promotion-preview', discoPromotionIpRateLimit, async (req, res) => {
  const { ean } = req.body || {}
  try {
    const promotion = await fetchDiscoPromotion(ean)
    res.json({ promotion })
  } catch (error) {
    console.error('Unable to verify Disco product promotion:', error)
    res.status(error instanceof InvalidDiscoPromotionRequestError ? 400 : 502).json({
      error: error instanceof InvalidDiscoPromotionRequestError
        ? error.message
        : 'No se pudo verificar la promoción publicada por Disco',
    })
  }
})

app.post('/products/disco-promotions-preview', discoPromotionIpRateLimit, async (req, res) => {
  try {
    const results = await fetchDiscoPromotionBatch(req.body?.eans, {
      fetchPromotion: fetchDiscoPromotion,
      sourceUrls: req.body?.sourceUrls,
    })
    const failedEans = results.filter(({ error }) => error).map(({ ean }) => ean)
    if (failedEans.length) {
      console.error('Unable to verify some Disco product promotions:', {
        failedCount: failedEans.length,
        eans: failedEans,
      })
    }
    return res.json({
      results: results.map(({ ean, status, promotion }) => ({ ean, status, promotion })),
    })
  } catch (error) {
    console.error('Unable to verify Disco product promotions:', error)
    return res.status(error instanceof InvalidDiscoPromotionBatchError ? 400 : 500).json({
      error: error instanceof InvalidDiscoPromotionBatchError
        ? error.message
        : 'No se pudieron verificar las promociones publicadas por Disco',
    })
  }
})

app.get('/products/:productId/price-history', async (req, res) => {
  const productId = String(req.params.productId)
  if (!/^[1-9]\d*$/.test(productId) || !Number.isSafeInteger(Number(productId))) {
    return res.status(400).json({ error: 'Product ID must be a positive safe integer' })
  }

  try {
    const { data, error } = await analysisReader
      .from('price_history')
      .select('offer_id, observed_at, cash_price, source')
      .eq('product_id', productId)
      .not('offer_id', 'is', null)
      .order('observed_at', { ascending: false })
      .limit(500)
    if (error) throw error

    return res.json((data || []).reverse().map((point) => ({
      offerId: point.offer_id,
      date: point.observed_at,
      avgPrice: Number(point.cash_price),
      minPrice: Number(point.cash_price),
      source: point.source,
    })))
  } catch (error) {
    console.error('Error fetching product price history:', error)
    return res.status(500).json({ error: 'Error fetching product price history' })
  }
})

app.get('/products', async (req, res) => {
  try {
    const search = String(req.query.search || '').trim()
    const requestedPage = Number(req.query.page || 1)
    const requestedLimit = Number(req.query.limit || 20)
    const page = Number.isFinite(requestedPage) && requestedPage > 0 ? Math.floor(requestedPage) : 1
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(Math.floor(requestedLimit), 100)
      : 20
    const parsedMaxPrice = Number(req.query.maxPrice || 1000000)
    const favoriteIds = [...new Set(String(req.query.favorites || '')
      .split(',')
      .map((id) => Number(id))
      .filter((id) => Number.isSafeInteger(id) && id > 0))]
    const queryArgs = {
      p_search: search,
      p_category: String(req.query.category || ''),
      p_subcategory: String(req.query.subcategory || ''),
      p_brand: String(req.query.brand || ''),
      p_supermarket: String(req.query.supermarket || ''),
      p_price_status: String(req.query.status || 'todos'),
      p_sort: String(req.query.sort || 'id-asc'),
      p_max_price: Number.isFinite(parsedMaxPrice) ? parsedMaxPrice : 1000000,
      p_favorites_only: req.query.favoritesOnly === 'true',
      p_favorite_ids: favoriteIds,
      p_valid_only: req.query.catalogOnly === 'true',
      p_rules_version: priceStatusRulesVersion,
    }
    const cacheKey = JSON.stringify({
      ...queryArgs,
      p_favorite_ids: [...favoriteIds].sort((left, right) => left - right),
      catalogSortVersion,
    })
    const fetchCatalogPage = async (requestedPage, requestedPageLimit) => {
      const { data: payload } = await withSupabaseRetry(async () => {
        const { data, error, status } = await supabase.rpc('catalog_products_page', {
          ...queryArgs,
          p_page: requestedPage,
          p_limit: requestedPageLimit,
        })
        if (error) {
          throw Object.assign(new Error(error.message), error, { status })
        }
        return { data }
      })
      const total = Number(payload?.total)
      const responsePage = Number(payload?.page)
      const responseLimit = Number(payload?.limit)
      if (!payload || typeof payload !== 'object'
        || !Array.isArray(payload.data)
        || !Number.isFinite(total)
        || !Number.isFinite(responsePage)
        || !Number.isFinite(responseLimit)) {
        throw new Error('Catalog pagination RPC returned an invalid response')
      }
      return {
        data: payload.data,
        total,
        page: responsePage,
        limit: responseLimit,
      }
    }
    let data
    try {
      data = await catalogPageCache.getPage({
        key: cacheKey,
        page,
        limit,
        loadPage: fetchCatalogPage,
      })
    } catch (error) {
      console.error('Supabase catalog pagination error:', error)
      if (error?.code === '57014') {
        return res.status(504).json({
          error: 'Catalog query exceeded the database statement timeout',
          code: 'CATALOG_QUERY_TIMEOUT',
        })
      }
      return res.status(500).json({ error: 'Error fetching products' })
    }
    const cacheHit = data?.cacheHit === true
    res.set('X-Catalog-Cache', cacheHit ? 'HIT' : 'MISS')
    res.json({
      data: data.data,
      total: data.total,
      page: data.page,
      limit: data.limit,
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

async function loadFreshPriceUpdateLogs(database, productIds) {
  const targetIds = new Set(productIds.map(String))
  const logs = []
  const pageSize = 500
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await database
      .from('price_update_log')
      .select('updated_at, changes')
      .order('updated_at', { ascending: true })
      .range(offset, offset + pageSize - 1)
    if (error) throw error
    logs.push(...(data || []))
    if (!data || data.length < pageSize) break
  }
  return logs.filter((log) => Array.isArray(log.changes)
    && log.changes.some((change) => targetIds.has(String(change.productId))))
}

async function refreshCurrentPriceStatuses(productIds) {
  const { analyses, unavailableProductIds } = await analyzePriceStatusBatchWithOriginOfferIsolation(
    freshPriceStatusAnalyzer,
    productIds,
  )
  const rows = buildCurrentPriceStatusRows(analyses)
  const expectedIds = new Set(productIds.map(String))
  const unavailableIds = new Set(unavailableProductIds)
  const actualIds = new Set(rows.map((row) => row.product_id))
  if (unavailableIds.size !== unavailableProductIds.length
    || rows.length !== analyses.length
    || actualIds.size !== rows.length
    || rows.length + unavailableIds.size !== expectedIds.size
    || [...actualIds].some((id) => unavailableIds.has(id))
    || [...actualIds, ...unavailableIds].some((id) => !expectedIds.has(id))) {
    throw new Error('Fresh price analysis did not return one status or one explicit source-offer failure for every product')
  }
  if (unavailableProductIds.length) {
    console.error('Unable to refresh products without a visible source-store offer', {
      count: unavailableProductIds.length,
      sampleProductIds: unavailableProductIds.slice(0, 10),
    })
  }
  if (durablePriceStatusQueueEnabled) {
    return rows
  }

  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const savedCount = await saveCurrentPriceStatuses(supabaseAdmin, analyses)
    if (savedCount > 0) invalidateCatalogPageCache()
    return savedCount
  }
  return []
}

async function enqueueRelatedPriceStatuses(productId, includeScope = true, previousProduct = null) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return
  const ids = new Set([String(productId)])
  const { data: dependents, error: dependencyError } = await analysisReader
    .from('product_price_status')
    .select('product_id')
    .contains('comparable_product_ids', [productId])
  if (dependencyError) throw dependencyError
  for (const dependent of dependents || []) ids.add(String(dependent.product_id))

  if (includeScope) {
    const { data: product, error: productError } = await supabase
      .from('products')
      .select('category_id, subcategory_id')
      .eq('id', productId)
      .maybeSingle()
    if (productError) throw productError
    const scopes = [
      product && { category_id: product.category_id, subcategory_id: product.subcategory_id },
      previousProduct && { category_id: previousProduct.category_id, subcategory_id: previousProduct.subcategory_id },
    ].filter(Boolean)
    for (const scope of scopes) {
      if (!scope.subcategory_id && !scope.category_id) continue
      let query = supabase.from('products').select('id')
      query = scope.subcategory_id
        ? query.eq('subcategory_id', scope.subcategory_id)
        : query.eq('category_id', scope.category_id)
      const { data: relatedProducts, error: relatedError } = await query
      if (relatedError) throw relatedError
      for (const related of relatedProducts || []) ids.add(String(related.id))
    }
  }

  await priceStatusQueue.enqueue([...ids])
}

function scheduleRelatedPriceStatusRefresh(productId, includeScope = true, previousProduct = null) {
  if (durablePriceStatusQueueEnabled) return
  void enqueueRelatedPriceStatuses(productId, includeScope, previousProduct)
    .catch((error) => console.error('Unable to queue related current price statuses', error))
}

// GET /analysis/products - return the most recently persisted status for each product
function serializeCurrentPriceStatus(status) {
  const details = status.analysis_details || {}
  const nullableNumber = (value) => value === null || value === undefined || value === ''
    ? null
    : Number.isFinite(Number(value)) ? Number(value) : null
  return {
    product: { id: status.product_id },
    classification: status.classification,
    score: nullableNumber(status.anomaly_score),
    offerScore: nullableNumber(status.offer_score),
    confidence: status.confidence || null,
    confidencePercentage: nullableNumber(status.confidence_percentage),
    dataQuality: status.data_quality || null,
    analyzedAt: status.analyzed_at,
    indicators: details.indicators || null,
    references: details.references || null,
    priceHistory: details.priceHistory || null,
    pricePeriods: details.pricePeriods || null,
    populatedPeriods: nullableNumber(details.populatedPeriods),
    evolutionAvailable: details.evolutionAvailable ?? null,
    taxonomy: details.taxonomy || null,
  }
}

function serializeFreshPriceAnalysis(analysis) {
  return {
    product: { id: analysis.product.id },
    classification: analysis.classification,
    score: analysis.score,
    offerScore: analysis.offerScore,
    confidence: analysis.confidence,
    confidencePercentage: analysis.confidencePercentage,
    dataQuality: analysis.dataQuality,
    analyzedAt: analysis.analyzedAt,
    indicators: analysis.indicators,
    references: analysis.references,
    priceHistory: analysis.priceHistory,
    pricePeriods: analysis.pricePeriods,
    populatedPeriods: analysis.populatedPeriods,
    evolutionAvailable: analysis.evolutionAvailable,
    taxonomy: analysis.taxonomy,
  }
}

app.get('/analysis/products/:productId', async (req, res) => {
  try {
    if (req.query.refresh === 'true') {
      const productId = String(req.params.productId)
      if (!/^[1-9]\d*$/.test(productId) || !Number.isSafeInteger(Number(productId))) {
        return res.status(400).json({ error: 'Product ID must be a positive safe integer' })
      }
      if (!supabaseAdmin) {
        return res.status(503).json({
          error: 'Fresh price analysis is not available',
          detail: 'Configure SUPABASE_SERVICE_ROLE_KEY on the server to refresh stale product analysis',
        })
      }

      const [analysis] = await freshPriceStatusAnalyzer.analyzeProductIds([productId])
      if (!analysis) return res.status(404).json({ error: 'Product not found' })
      if (durablePriceStatusQueueEnabled) {
        await priceStatusQueue.enqueue([productId])
      } else {
        const savedCount = await saveCurrentPriceStatuses(supabaseAdmin, [analysis])
        if (savedCount > 0) invalidateCatalogPageCache()
      }
      return res.json(serializeFreshPriceAnalysis(analysis))
    }

    const { data, error } = await analysisReader
      .from('product_price_status')
      .select('product_id, classification, anomaly_score, offer_score, confidence, confidence_percentage, data_quality, analysis_details, analyzed_at')
      .eq('product_id', req.params.productId)
      .maybeSingle()

    if (error) {
      console.error('Error fetching persisted current price status', error)
      return res.status(503).json({
        error: 'Current price status is not available',
        detail: 'Verify the product_price_status migration and SUPABASE_SERVICE_ROLE_KEY configuration',
      })
    }
    if (!data) return res.status(404).json({ error: 'Current price status not found' })
    return res.json(serializeCurrentPriceStatus(data))
  } catch (error) {
    console.error('Error fetching persisted current price status', error)
    return res.status(500).json({ error: 'Error fetching current price status' })
  }
})

app.get('/analysis/products', async (req, res) => {
  try {
    if (req.query.productIds !== undefined) {
      if (typeof req.query.productIds !== 'string') {
        return res.status(400).json({ error: 'productIds must be a comma-separated list of product IDs' })
      }

      const requestedIds = req.query.productIds.split(',').map((id) => id.trim())
      const maxProductId = '9223372036854775807'
      if (!requestedIds.length
        || requestedIds.length > 100
        || requestedIds.some((id) => !/^[1-9]\d{0,18}$/.test(id)
          || (id.length === 19 && id > maxProductId))) {
        return res.status(400).json({ error: 'productIds must contain between 1 and 100 valid product IDs' })
      }

      const productIds = [...new Set(requestedIds)]
      const { data, error } = await analysisReader
        .from('product_price_status')
        .select('product_id, classification, anomaly_score, offer_score, confidence, confidence_percentage, data_quality, analysis_details, analyzed_at')
        .in('product_id', productIds)
      if (error) {
        console.error('Error fetching batched current price statuses', error)
        return res.status(503).json({
          error: 'Current price status is not available',
          detail: 'Verify the product_price_status migration and SUPABASE_SERVICE_ROLE_KEY configuration',
        })
      }
      return res.json((data || []).map(serializeCurrentPriceStatus))
    }

    const analyses = []
    const pageSize = 500
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await analysisWriter
        .from('product_price_status')
        .select('product_id, classification, anomaly_score, offer_score, confidence, confidence_percentage, data_quality, analysis_details, analyzed_at')
        .order('product_id', { ascending: true })
        .range(offset, offset + pageSize - 1)
      if (error) {
        console.error('Error fetching persisted current price statuses', error)
        return res.status(503).json({
          error: 'Current price status is not available',
          detail: 'Verify the product_price_status migration and SUPABASE_SERVICE_ROLE_KEY configuration',
        })
      }
      analyses.push(...(data || []).map(serializeCurrentPriceStatus))
      if ((data || []).length < pageSize) break
    }
    res.json(analyses)
  } catch (error) {
    console.error('Error fetching persisted current price statuses', error)
    res.status(500).json({ error: 'Error fetching current price status' })
  }
})

app.get('/analysis/catalog-taxonomy-review', requireAdmin, async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({
        error: 'El relevamiento de categorías requiere SUPABASE_SERVICE_ROLE_KEY en el backend.',
      })
    }

    const requestedPage = Number(req.query.page || 1)
    const requestedLimit = Number(req.query.limit || 20)
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1
    const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, 50)
      : 20
    const status = ['pending', 'resolved', 'dismissed', 'all'].includes(String(req.query.status || 'pending'))
      ? String(req.query.status || 'pending')
      : 'pending'

    if (req.query.refresh === 'true') catalogTaxonomyReviewCache = null

    if (!catalogTaxonomyReviewCache || catalogTaxonomyReviewCache.expiresAt <= Date.now()) {
      const [
        { count, error: countError },
        { data: categories, error: categoriesError },
        { data: subcategories, error: subcategoriesError },
        { data: decisions, error: decisionsError },
      ] = await Promise.all([
        analysisWriter.from('products').select('id', { count: 'exact', head: true }),
        analysisWriter.from('categories').select('id,name'),
        analysisWriter.from('subcategories').select('id,name,category_id'),
        analysisWriter.from('catalog_taxonomy_review_decisions').select('product_id,status,admin_username,updated_at'),
      ])
      if (countError) throw countError
      if (categoriesError) throw categoriesError
      if (subcategoriesError) throw subcategoriesError
      if (decisionsError) throw decisionsError

      const pageSize = 1000
      const pageCount = Math.ceil(Number(count || 0) / pageSize)
      const productPages = await Promise.all(
        Array.from({ length: pageCount }, (_, index) => {
          const start = index * pageSize
          return analysisWriter
            .from('products')
            .select('id,name,source,source_category,source_subcategory,category_id,subcategory_id,classification_source,brands(name),categories(id,name),subcategories(id,name)')
            .order('id', { ascending: true })
            .range(start, start + pageSize - 1)
        }),
      )
      for (const result of productPages) {
        if (result.error) throw result.error
      }

      const categoryIdsByName = new Map(
        (categories || []).map((category) => [String(category.name).toLowerCase(), category.id]),
      )
      const subcategoryIdsByCategoryAndName = new Map(
        (subcategories || []).map((subcategory) => [
          `${subcategory.category_id}:${String(subcategory.name).toLowerCase()}`,
          subcategory.id,
        ]),
      )
      const products = productPages.flatMap((result) => result.data || [])
      const items = buildCatalogTaxonomyReview(products, decisions || []).map((item) => {
        const suggestedCategoryId = item.suggestedCategory
          ? categoryIdsByName.get(String(item.suggestedCategory).toLowerCase()) || null
          : null
        const suggestedSubcategoryId = suggestedCategoryId
          ? subcategoryIdsByCategoryAndName.get(`${suggestedCategoryId}:${String(item.suggestedSubcategory).toLowerCase()}`) || null
          : null
        return { ...item, suggestedCategoryId, suggestedSubcategoryId }
      })

      catalogTaxonomyReviewCache = {
        items,
        generatedAt: new Date().toISOString(),
        expiresAt: Date.now() + 60_000,
      }
    }

    const allItems = catalogTaxonomyReviewCache.items
    const summary = {
      pending: allItems.filter((item) => item.decision === 'pending').length,
      resolved: allItems.filter((item) => item.decision === 'resolved').length,
      dismissed: allItems.filter((item) => item.decision === 'dismissed').length,
      total: allItems.length,
    }
    const filteredItems = status === 'all'
      ? allItems
      : allItems.filter((item) => item.decision === status)
    const totalPages = Math.max(1, Math.ceil(filteredItems.length / limit))
    const safePage = Math.min(page, totalPages)

    res.json({
      generatedAt: catalogTaxonomyReviewCache.generatedAt,
      status,
      summary,
      page: safePage,
      limit,
      total: filteredItems.length,
      totalPages,
      items: filteredItems.slice((safePage - 1) * limit, safePage * limit),
    })
  } catch (error) {
    console.error('Error generating catalog taxonomy review', error)
    res.status(500).json({
      error: 'No se pudo generar el relevamiento de categorías',
      detail: error.message || 'Unknown error',
    })
  }
})

app.post('/review/catalog-taxonomy-decisions', requireAdmin, async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({
        error: 'La revisión de categorías requiere SUPABASE_SERVICE_ROLE_KEY en el backend.',
      })
    }

    const productId = String(req.body?.productId || '').trim()
    const status = String(req.body?.status || '')
    if (!/^\d+$/.test(productId)) {
      return res.status(400).json({ error: 'productId must be a positive integer' })
    }
    if (!['resolved', 'dismissed', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'status must be resolved, dismissed, or pending' })
    }

    if (status === 'pending') {
      const { error } = await supabaseAdmin
        .from('catalog_taxonomy_review_decisions')
        .delete()
        .eq('product_id', productId)
      if (error) throw error
      catalogTaxonomyReviewCache = null
      return res.json({ success: true, status })
    }

    if (status === 'resolved') {
      const subcategoryId = String(req.body?.subcategoryId || '').trim()
      if (!isCatalogUuid(subcategoryId)) {
        return res.status(400).json({ error: 'A valid subcategoryId is required to resolve a product' })
      }

      const [
        { data: subcategory, error: subcategoryError },
        { data: previousProduct, error: productError },
      ] = await Promise.all([
        supabaseAdmin.from('subcategories').select('id,category_id').eq('id', subcategoryId).maybeSingle(),
        supabaseAdmin.from('products').select('id,category_id,subcategory_id').eq('id', productId).maybeSingle(),
      ])
      if (subcategoryError) throw subcategoryError
      if (productError) throw productError
      if (!subcategory) return res.status(400).json({ error: 'La subcategoría seleccionada no existe' })
      if (!previousProduct) return res.status(404).json({ error: 'No se encontró el producto' })

      const { error: updateError } = await supabaseAdmin
        .from('products')
        .update({
          category_id: subcategory.category_id,
          subcategory_id: subcategory.id,
          classification_source: 'manual',
          classification_confidence: 'manual',
        })
        .eq('id', productId)
      if (updateError) throw updateError

      if (
        String(previousProduct.category_id || '') !== String(subcategory.category_id)
        || String(previousProduct.subcategory_id || '') !== String(subcategory.id)
      ) {
        invalidateCatalogPageCache()
        scheduleRelatedPriceStatusRefresh(productId, true, previousProduct)
      }
    }

    const { data: decision, error: decisionError } = await supabaseAdmin
      .from('catalog_taxonomy_review_decisions')
      .upsert({
        product_id: Number(productId),
        status,
        admin_username: req.admin,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'product_id' })
      .select()
      .single()
    if (decisionError) throw decisionError

    catalogTaxonomyReviewCache = null
    res.json({ success: true, decision })
  } catch (error) {
    console.error('Error saving catalog taxonomy review decision', error)
    const capacityError = createPriceStatusQueueErrorPayload(error, { rolledBack: true })
    if (capacityError) return res.status(503).json(capacityError)
    if (error.code === '23503' || error.code === '23514') {
      return res.status(409).json({
        error: 'La clasificación cambió durante la operación; volvé a intentarlo.',
      })
    }
    res.status(500).json({
      error: 'No se pudo guardar la decisión de revisión',
      detail: error.message || 'Unknown error',
    })
  }
})

app.get('/analysis/cross-source-matches', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const sourceFilter = String(req.query.source || '').trim().toLowerCase()
    const allowedSources = new Set(['mami', 'disco', 'all'])
    const selectedSources = allowedSources.has(sourceFilter) ? sourceFilter : 'all'

    const sourceQueries = []
    if (selectedSources === 'all' || selectedSources === 'mami') {
      sourceQueries.push(
        analysisReader
          .from('products')
          .select('id,name,image,source,source_product_id,source_sku,ean,category_id,subcategory_id,brands(name),categories(name),subcategories(name),offers(supermarket,cash_price)')
          .eq('source', 'mami')
          .order('id', { ascending: true }),
      )
    }
    if (selectedSources === 'all' || selectedSources === 'disco') {
      sourceQueries.push(
        analysisReader
          .from('products')
          .select('id,name,image,source,source_product_id,source_sku,ean,category_id,subcategory_id,brands(name),categories(name),subcategories(name),offers(supermarket,cash_price)')
          .eq('source', 'disco')
          .order('id', { ascending: true }),
      )
    }

    const productResults = await Promise.all(sourceQueries)
    const includesMami = selectedSources === 'all' || selectedSources === 'mami'
    const includesDisco = selectedSources === 'all' || selectedSources === 'disco'

    const mamiProducts = includesMami ? (productResults[0]?.data || []) : []
    const discoProducts = includesDisco ? (productResults[includesMami ? 1 : 0]?.data || []) : []

    const report = auditCrossSourceProducts(mamiProducts, discoProducts)
    const reviewDecisions = await listReviewDecisions()
    const decisionMap = Object.fromEntries(reviewDecisions.map((entry) => [entry.pairKey, entry]))
    const enrichedPairs = (report.pairs || []).map((pair) => {
      const leftId = pair.products?.mami?.id ?? null
      const rightId = pair.products?.disco?.id ?? null
      const key = normalizePairKey({ mamiProductId: leftId, discoProductId: rightId })
      const reviewDecision = decisionMap[key]
      return {
        ...pair,
        reviewDecision: reviewDecision || null,
        decisionStatus: reviewDecision?.status || pair.status || 'revisión',
      }
    })

    res.json({
      source: selectedSources,
      generatedAt: new Date().toISOString(),
      readOnly: true,
      writeSafety: {
        ...report.writeSafety,
        databaseWrites: false,
        mutationSurface: 'read_only_cross_source_audit',
        reason: 'This endpoint only reads products and compares them in memory; it never inserts or updates rows.',
      },
      summary: report.summary,
      examples: report.examples,
      pairs: enrichedPairs.filter((pair) => !pair.reviewDecision),
    })
  } catch (error) {
    console.error('Error generating cross-source audit', error)
    res.status(500).json({ error: 'Error generating cross-source audit', detail: error.message || 'Unknown error' })
  }
})

app.get('/review/cross-source-decisions', requireAdmin, requireServiceRole, async (req, res) => {
  const decisions = await listReviewDecisions()
  const productIds = [...new Set(decisions
    .flatMap((decision) => [decision.mamiProductId, decision.discoProductId])
    .filter((id) => id !== null && id !== undefined && String(id).trim() !== '')
    .map(Number)
    .filter(Number.isFinite))]
  let namesById = new Map()
  if (productIds.length) {
    const { data: products, error } = await analysisWriter
      .from('products')
      .select('id, name')
      .in('id', productIds)
    if (error) {
      console.error('Error loading products for cross-source review decisions', error)
      return res.status(500).json({ error: 'No se pudieron cargar los nombres de productos revisados' })
    }
    namesById = new Map((products || []).map((product) => [String(product.id), product.name]))
  }
  const enrichedDecisions = decisions.map((decision) => ({
    ...decision,
    mamiProductName: namesById.get(String(decision.mamiProductId)) || null,
    discoProductName: namesById.get(String(decision.discoProductId)) || null,
    isGrouped: shouldGroupReviewDecision(decision),
  }))
  res.json({
    source: 'cross_source',
    decisions: enrichedDecisions,
    count: enrichedDecisions.length,
    summary: summarizeReviewDecisions(enrichedDecisions),
  })
})

app.post('/review/cross-source-decisions/reevaluate', requireAdmin, reevaluateCrossSourceDecisions)

app.post('/review/cross-source-decisions', requireAdmin, async (req, res) => {
  try {
    const { pairKey, mamiProductId, discoProductId, status, reasonCodes = [], confidence, evidence = {} } = req.body || {}
    if (!pairKey && !(mamiProductId || discoProductId)) {
      return res.status(400).json({ error: 'pairKey or product IDs are required' })
    }
    const normalizedStatus = ['match', 'no_match', 'revisión'].includes(status) ? status : 'revisión'
    const saved = await upsertReviewDecision({
      pairKey,
      mamiProductId,
      discoProductId,
      status: normalizedStatus,
      reasonCodes,
      confidence,
      evidence,
      admin: req.admin,
    })
    invalidateCatalogPageCache()
    res.status(201).json({ success: true, decision: saved })
  } catch (error) {
    console.error('Error saving review decision', error)
    res.status(500).json({ error: 'Error saving review decision', detail: error.message || 'Unknown error' })
  }
})

app.get('/review/product-match-decisions', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const source = String(req.query.source || '').trim().toLowerCase()
    const sourceProductId = String(req.query.sourceProductId || '').trim()
    const sourceProductIds = String(req.query.sourceProductIds || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(source)) {
      return res.status(400).json({ error: 'El supermercado de origen no es válido' })
    }
    if (sourceProductId) sourceProductIds.push(sourceProductId)
    const uniqueIds = [...new Set(sourceProductIds)]
    if (!uniqueIds.length || uniqueIds.length > 500
      || uniqueIds.some((id) => !/^[\w.-]{1,100}$/.test(id))) {
      return res.status(400).json({ error: 'Indicá entre 1 y 500 IDs de producto de origen válidos' })
    }
    const decisions = await listProductMatchDecisions({ source, sourceProductIds: uniqueIds })
    res.json({ source, decisions, count: decisions.length, readOnly: true })
  } catch (error) {
    console.error('Error loading product match review decisions', error)
    res.status(500).json({
      error: 'No se pudieron consultar las decisiones de matching',
      detail: error.message || 'Unknown error',
    })
  }
})

app.post('/review/product-match-decisions', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {}
    const source = String(body.source || '').trim().toLowerCase()
    const sourceProductId = String(body.sourceProductId || '').trim()
    const sourceSku = String(body.sourceSku || '').trim()
    const decisionType = String(body.decisionType || '').trim()
    const status = String(body.status || '').trim()
    const localProductId = body.localProductId === null || body.localProductId === undefined
      ? null
      : Number(body.localProductId)
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(source)
      || !/^[\w.-]{1,100}$/.test(sourceProductId)
      || sourceSku.length > 100) {
      return res.status(400).json({ error: 'La identidad del producto de origen no es válida' })
    }
    if (!['match', 'no_match', 'no_comparable'].includes(decisionType)
      || !['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'El tipo o estado de la decisión no es válido' })
    }
    if ((decisionType === 'no_comparable' && localProductId !== null)
      || (decisionType !== 'no_comparable'
        && (!Number.isSafeInteger(localProductId) || localProductId <= 0))) {
      return res.status(400).json({ error: 'La decisión requiere un candidato local válido o ninguno para no_comparable' })
    }
    const sourceInput = body.sourceProduct
    if (!sourceInput || typeof sourceInput !== 'object' || Array.isArray(sourceInput)) {
      return res.status(400).json({ error: 'Falta la evidencia actual del producto de origen' })
    }
    const sourceSnapshot = buildIdentitySnapshot(sourceInput, {
      source,
      sourceProductId,
      sourceSku,
    })
    if (!sourceSnapshot.name) {
      return res.status(400).json({ error: 'El nombre del producto de origen es obligatorio' })
    }
    let localSnapshot = {}
    if (localProductId !== null) {
      const { data: localProduct, error: localProductError } = await analysisWriter
        .from('products')
        .select('id, name, source, source_product_id, source_sku, ean, brands(name)')
        .eq('id', localProductId)
        .maybeSingle()
      if (localProductError) throw localProductError
      if (!localProduct) return res.status(404).json({ error: 'No existe el producto local indicado' })
      if (String(localProduct.source || '').toLowerCase() === source) {
        return res.status(409).json({ error: 'El candidato local no puede pertenecer al mismo supermercado de origen' })
      }
      localSnapshot = buildIdentitySnapshot(localProduct)
      if (decisionType === 'match' && status === 'approved') {
        const compatibilityIssues = approvedMatchCompatibilityIssues(sourceSnapshot, localSnapshot)
        if (compatibilityIssues.length) {
          return res.status(409).json({
            error: 'No se puede aprobar una coincidencia con diferencias de identidad incompatibles',
            compatibilityIssues,
          })
        }
      }
    }
    const evidence = body.evidence ?? {}
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)
      || JSON.stringify(evidence).length > 10000) {
      return res.status(400).json({ error: 'La evidencia debe ser un objeto JSON de hasta 10 KB' })
    }
    const decision = await upsertProductMatchDecision({
      source,
      sourceProductId,
      sourceSku,
      localProductId,
      decisionType,
      status,
      sourceSnapshot,
      localSnapshot,
      evidence,
      reviewedBy: String(req.admin || 'admin').slice(0, 100),
    }, analysisWriter)
    res.status(201).json({ success: true, decision })
  } catch (error) {
    console.error('Error saving product match review decision', error)
    res.status(500).json({
      error: 'No se pudo guardar la decisión de matching',
      detail: error.message || 'Unknown error',
    })
  }
})

app.delete('/review/cross-source-decisions', requireAdmin, async (req, res) => {
  await clearReviewDecisions()
  invalidateCatalogPageCache()
  res.json({ success: true, cleared: true, count: 0 })
})

app.delete('/review/cross-source-decisions/:pairKey', requireAdmin, async (req, res) => {
  try {
    const pairKey = String(req.params.pairKey || '').trim()
    if (!pairKey || pairKey.length > 200) {
      return res.status(400).json({ error: 'pairKey is invalid' })
    }
    const result = await deleteReviewDecision(pairKey)
    if (result.grouped) {
      return res.status(409).json({ error: 'Este par forma parte de una agrupación manual y no se puede reabrir' })
    }
    if (!result.deleted) {
      return res.status(404).json({ error: 'No hay un par marcado en revisión con esa clave' })
    }
    invalidateCatalogPageCache()
    res.json({ success: true, pairKey, status: 'pending' })
  } catch (error) {
    console.error('Error reopening cross-source review decision', error)
    res.status(500).json({ error: 'No se pudo reabrir el par para revisión' })
  }
})

app.post('/upload-csv', requireAdmin, (req, res) => {
  res.json({ success: true })
})

app.get('/categories', async (req, res) => {
  try {
    const { data, error } = await supabase.from('categories').select('id, name')
    if (error) return res.status(500).json([])
    res.json(data || [])
  } catch {
    res.status(500).json([])
  }
})

app.post('/categories', requireAdmin, async (req, res) => {
  try {
    const { name } = req.body || {}
    if (!name) return res.status(400).json({ error: 'Category name is required' })
    const { data, error } = await supabaseAdmin.from('categories').insert({ name }).select().single()
    if (error) {
      console.error('Error creating category', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: 'Error creating category' })
    }
    res.json(data)
  } catch (error) {
    console.error(error)
    const capacityError = createPriceStatusQueueErrorPayload(error)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.put('/categories/:id', requireAdmin, async (req, res) => {
  try {
    const { name } = req.body || {}
    const { id } = req.params
    if (!name) return res.status(400).json({ error: 'Category name is required' })
    const { data, error } = await supabaseAdmin.from('categories').update({ name }).eq('id', id).select().single()
    if (error) {
      console.error('Error updating category', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: 'Error updating category' })
    }
    res.json(data)
  } catch (error) {
    console.error(error)
    const capacityError = createPriceStatusQueueErrorPayload(error)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.delete('/categories/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params
    const { count: productCount, error: productsError } = await supabase
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('category_id', id)
    if (productsError) {
      console.error('Error checking category products', productsError)
      return res.status(500).json({ error: 'No se pudo comprobar si la categoría tiene productos' })
    }
    if (productCount > 0) {
      return res.status(409).json({ error: 'No se puede eliminar: la categoría tiene productos asociados' })
    }
    const { error } = await supabaseAdmin.from('categories').delete().eq('id', id)
    if (error) {
      console.error('Error deleting category', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: error.message || 'Error deleting category' })
    }
    res.json({ success: true })
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.post('/subcategories', requireAdmin, async (req, res) => {
  try {
    const { name, category_id } = req.body || {}
    const categoryId = normalizeOptionalReference(category_id)
    if (!name?.trim() || !categoryId) {
      return res.status(400).json({ error: 'Subcategory name and category are required' })
    }
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'Subcategory administration requires SUPABASE_SERVICE_ROLE_KEY' })
    }
    const classification = await validateProductClassification(
      supabaseAdmin,
      categoryId,
      null,
    )
    if (!classification.valid) {
      return res.status(classification.status).json({ error: classification.error })
    }
    const { data, error } = await supabaseAdmin.from('subcategories')
      .insert({ name: name.trim(), category_id: classification.categoryId })
      .select()
      .single()
    if (error) {
      console.error('Error creating subcategory', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      if (error.code === '23503') {
        return res.status(409).json({ error: 'The selected category changed during the operation.' })
      }
      return res.status(500).json({ error: 'Error creating subcategory' })
    }
    res.json(data)
  } catch (error) {
    console.error(error)
    const capacityError = createPriceStatusQueueErrorPayload(error)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.put('/subcategories/:id', requireAdmin, categoryIntegrityHandlers.update)

app.delete('/subcategories/:id', requireAdmin, categoryIntegrityHandlers.remove)

app.get('/brands', async (req, res) => {
  try {
    const { data, error } = await supabase.from('brands').select('id, name')
    if (error) return res.status(500).json([])
    res.json(data || [])
  } catch {
    res.status(500).json([])
  }
})

app.post('/brands', requireAdmin, async (req, res) => {
  try {
    const { name } = req.body || {}
    const normalizedName = normalizeBrandName(name)
    if (!normalizedName) return res.status(400).json({ error: 'Brand name is required' })

    const { data: existingBrands, error: listError } = await supabase.from('brands').select('id, name')
    if (listError) {
      console.error('Error reading brands', listError)
      return res.status(500).json({ error: 'Error reading brands' })
    }

    const existing = (existingBrands || []).find((brand) => normalizeBrandName(brand.name) === normalizedName)
    if (existing) {
      return res.json(existing)
    }

    const { data, error } = await supabaseAdmin.from('brands').insert({ name: normalizedName }).select().single()
    if (error) {
      console.error('Error creating brand', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: 'Error creating brand' })
    }
    res.json(data)
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.put('/brands/:id', requireAdmin, requireBrandCatalogWrite, async (req, res) => {
  try {
    const { name } = req.body || {}
    const { id } = req.params
    const normalizedName = normalizeBrandName(name)
    if (!normalizedName) return res.status(400).json({ error: 'Brand name is required' })

    const { data: existingBrands, error: listError } = await supabase.from('brands').select('id, name')
    if (listError) {
      console.error('Error reading brands', listError)
      return res.status(500).json({ error: 'Error reading brands' })
    }

    const duplicate = (existingBrands || []).find((brand) => String(brand.id) !== String(id) && normalizeBrandName(brand.name) === normalizedName)
    if (duplicate) {
      return res.status(409).json({ error: 'Ya existe una marca equivalente', duplicate })
    }

    const { data, error } = await supabaseAdmin.from('brands').update({ name: normalizedName }).eq('id', id).select().single()
    if (error) {
      console.error('Error updating brand', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: 'Error updating brand' })
    }
    res.json(data)
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.delete('/brands/:id', requireAdmin, requireBrandCatalogWrite, async (req, res) => {
  try {
    const { id } = req.params

    const { data: targetBrand, error: targetError } = await supabase.from('brands').select('id, name').eq('id', id).single()
    if (targetError || !targetBrand) {
      return res.status(404).json({ error: 'Brand not found' })
    }

    const normalizedTarget = normalizeBrandName(targetBrand.name)
    const { data: otherBrands, error: listError } = await supabase.from('brands').select('id, name').neq('id', id)
    if (listError) {
      console.error('Error reading brand duplicates', listError)
      return res.status(500).json({ error: 'Error reading brands' })
    }

    const replacementBrand = (otherBrands || []).find((brand) => normalizeBrandName(brand.name) === normalizedTarget)
    if (replacementBrand) {
      const { error: reassignError } = await supabaseAdmin.from('products').update({ brand_id: replacementBrand.id }).eq('brand_id', id)
      if (reassignError) {
        console.error('Error reassigning products before deleting brand', reassignError)
        const capacityError = createPriceStatusQueueErrorPayload(reassignError)
        if (capacityError) return res.status(503).json(capacityError)
        return res.status(500).json({ error: 'No se pudo reubicar los productos antes de borrar la marca' })
      }
    }

    const { error } = await supabaseAdmin.from('brands').delete().eq('id', id)
    if (error) {
      console.error('Error deleting brand', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: 'Error deleting brand' })
    }

    res.json({ success: true })
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e)
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.get('/supermarkets', async (req, res) => {
  try {
    const { data, error } = await supabase.from('supermarkets').select('id, name, image').order('name')
    if (error) return res.status(500).json([])
    res.json(data || [])
  } catch {
    res.status(500).json([])
  }
})

app.get('/supermarket-locations', customerIpReadRateLimit, async (req, res) => {
  const city = String(req.query.city || '').trim()
  const storeName = String(req.query.store || '').trim()
  if (!city || city.length > 100 || !storeName || storeName.length > 80) {
    return res.status(400).json({ error: 'Selecciona una ciudad y un comercio válidos.' })
  }

  const addresses = getUserProvidedSupermarketLocations(city, storeName)
  return res.json({ addresses })
})

app.post('/supermarkets', requireAdmin, async (req, res) => {
  try {
    const { name, image } = req.body || {}
    if (!name?.trim()) return res.status(400).json({ error: 'Supermarket name is required' })
    const { data, error } = await supabaseAdmin.from('supermarkets').insert({ name: name.trim(), image: image?.trim() || null }).select().single()
    if (error) {
      console.error('Error creating supermarket', error)
      return res.status(500).json({ error: 'Error creating supermarket' })
    }
    res.json(data)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.put('/supermarkets/:id', requireAdmin, async (req, res) => {
  try {
    const { name, image } = req.body || {}
    if (!name?.trim()) return res.status(400).json({ error: 'Supermarket name is required' })
    const { data, error } = await supabaseAdmin.from('supermarkets').update({ name: name.trim(), image: image?.trim() || null }).eq('id', req.params.id).select().single()
    if (error) {
      console.error('Error updating supermarket', error)
      return res.status(500).json({ error: 'Error updating supermarket' })
    }
    res.json(data)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.delete('/supermarkets/:id', requireAdmin, async (req, res) => {
  try {
    const { error } = await supabaseAdmin.from('supermarkets').delete().eq('id', req.params.id)
    if (error) {
      console.error('Error deleting supermarket', error)
      return res.status(500).json({ error: 'Error deleting supermarket' })
    }
    res.json({ success: true })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.post('/products', requireAdmin, requireCatalogWriteAllowedFromBody(), async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'La edición de productos requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
    }
    const { 
      name,
      category_id,
      brand_id,
      rating,
      image,
      supermarket,
      cashPrice,
      installmentsQuantity,
      installmentPrice,
      subcategory_id,
    } = req.body || {}

    if (!name) return res.status(400).json({ error: 'Product name is required' })

    const classification = await validateProductClassification(
      supabaseAdmin,
      normalizeOptionalReference(category_id),
      normalizeOptionalReference(subcategory_id),
    )
    if (!classification.valid) {
      return res.status(classification.status).json({ error: classification.error })
    }

    const { data: product, error: productError } = await supabaseAdmin
      .from('products')
      .insert({
        name,
        category_id: classification.categoryId,
        brand_id: normalizeOptionalReference(brand_id),
        rating,
        image,
        subcategory_id: classification.subcategoryId,
        classification_source: subcategory_id ? 'manual' : null,
        classification_confidence: subcategory_id ? 'manual' : null,
      })
      .select()
      .single()
    if (productError) {
      console.error('Error creating product', productError)
      const capacityError = createPriceStatusQueueErrorPayload(productError)
      if (capacityError) return res.status(503).json(capacityError)
      if (productError.code === '23503' || productError.code === '23514') {
        return res.status(409).json({ error: 'La categoría y subcategoría seleccionadas son incompatibles.' })
      }
      return res.status(500).json({ error: 'Error creating product' })
    }

    let offer = null
    if (supermarket || cashPrice || installmentsQuantity || installmentPrice) {
      const normalizedCashPrice = parsePrice(cashPrice)
      const normalizedInstallmentsQuantity = parsePrice(installmentsQuantity)
      const normalizedInstallmentPrice = parsePrice(installmentPrice)
      if (cashPrice && (!normalizedCashPrice || normalizedCashPrice <= 0)) {
        await supabaseAdmin.from('products').delete().eq('id', product.id)
        return res.status(400).json({ error: 'El precio contado debe ser un número mayor que cero' })
      }
      const { data: newOffer, error: offerError } = await analysisWriter
        .from('offers')
        .insert({
          product_id: product.id,
          supermarket: supermarket || 'Sin supermercado',
          cash_price: normalizedCashPrice,
          installments_quantity: normalizedInstallmentsQuantity,
          installment_price: normalizedInstallmentPrice,
        })
        .select()
        .single()

      if (offerError) {
        console.error('Error creating offer', offerError)
        const { error: rollbackError } = await supabaseAdmin.from('products').delete().eq('id', product.id)
        const capacityError = createPriceStatusQueueErrorPayload(offerError, {
          rolledBack: !rollbackError,
        })
        if (capacityError) {
          return res.status(503).json({
            ...capacityError,
            rolledBack: !rollbackError,
            ...(rollbackError ? { rollbackError: rollbackError.message } : {}),
          })
        }
        return res.status(500).json({ error: offerError.message || 'Error creating offer' })
      }
      offer = newOffer
      await recordPriceHistory({ productId: product.id, offerId: newOffer.id, cashPrice: newOffer.cash_price })
    }
    scheduleRelatedPriceStatusRefresh(product.id)

    const responsePayload = { ...product, offers: offer ? [offer] : [] }
    invalidateCatalogPageCache()
    res.json(responsePayload)
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: true })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.put('/products/:id', requireAdmin, requireProductCatalogWrite, async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'La edición de productos requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
    }
    const { id } = req.params
    const { name, category_id, subcategory_id, brand_id, rating, image } = req.body || {}
    const body = req.body || {}
    const { data: previousProduct, error: previousError } = await supabaseAdmin
      .from('products')
      .select('category_id, subcategory_id')
      .eq('id', id)
      .maybeSingle()
    if (previousError) throw previousError
    if (!previousProduct) return res.status(404).json({ error: 'Product not found' })

    const updatesClassification = Object.hasOwn(body, 'category_id') || Object.hasOwn(body, 'subcategory_id')
    let classification
    if (updatesClassification) {
      const requestedSubcategoryId = Object.hasOwn(body, 'subcategory_id')
        ? normalizeOptionalReference(subcategory_id)
        : previousProduct.subcategory_id
      const requestedCategoryId = Object.hasOwn(body, 'category_id')
        ? normalizeOptionalReference(category_id)
        : null
      const inferCategoryFromSubcategory =
        !Object.hasOwn(body, 'category_id')
        && Object.hasOwn(body, 'subcategory_id')
        && Boolean(requestedSubcategoryId)
      if (Object.hasOwn(body, 'category_id') && !requestedCategoryId && requestedSubcategoryId) {
        return res.status(409).json({ error: 'A category is required when a subcategory is selected.' })
      }
      classification = await validateProductClassification(
        supabaseAdmin,
        Object.hasOwn(body, 'category_id')
          ? requestedCategoryId
          : inferCategoryFromSubcategory ? null : previousProduct.category_id,
        requestedSubcategoryId,
      )
      if (!classification.valid) {
        return res.status(classification.status).json({ error: classification.error })
      }
    }

    const changes = {
      name,
      brand_id: normalizeOptionalReference(brand_id),
      rating,
      image,
    }
    if (updatesClassification) {
      changes.category_id = classification.categoryId
      changes.subcategory_id = classification.subcategoryId
      changes.classification_source = classification.subcategoryId ? 'manual' : null
      changes.classification_confidence = classification.subcategoryId ? 'manual' : null
    }
    const { data, error } = await supabaseAdmin
      .from('products')
      .update(changes)
      .eq('id', id)
      .select()
      .single()

    if (error) {
      console.error('Error updating product', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      if (error.code === '23503' || error.code === '23514') {
        return res.status(409).json({ error: 'La categoría y subcategoría seleccionadas son incompatibles.' })
      }
      if (error.code === '22P02') return res.status(400).json({ error: 'Invalid category or subcategory identifier' })
      return res.status(500).json({ error: error.message || 'Error updating product' })
    }

    invalidateCatalogPageCache()
    scheduleRelatedPriceStatusRefresh(id, true, previousProduct)
    res.json(data)
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: null })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.delete('/products/:id', requireAdmin, requireProductCatalogWrite, async (req, res) => {
  try {
    const { id } = req.params
    const { data: previousProduct, error: previousError } = await analysisWriter
      .from('products')
      .select('category_id, subcategory_id')
      .eq('id', id)
      .maybeSingle()
    if (previousError) throw previousError
    const { data, error } = await supabaseAdmin.rpc('delete_catalog_product', {
      p_product_id: Number(id),
    })
    if (error) {
      console.error('Error deleting product', error)
      const capacityError = createPriceStatusQueueErrorPayload(error, { rolledBack: true })
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: 'Error deleting product' })
    }
    if (data?.status === 'not_found') return res.status(404).json({ error: 'Product not found' })
    if (data?.status !== 'deleted') {
      console.error('Unexpected delete_catalog_product response', data)
      return res.status(500).json({ error: 'Error deleting product' })
    }
    invalidateCatalogPageCache()
    scheduleRelatedPriceStatusRefresh(id, true, previousProduct)
    res.json({ success: true })
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: true })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.post('/offers', requireAdmin, requireCatalogWriteAllowedFromBody(), async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'La administración de ofertas requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
    }
    const { 
      product_id,
      supermarket,
      cash_price,
      installments_quantity,
      installment_price,
      skipPriceChangeRecording = false,
    } = req.body || {}

    if (!product_id) return res.status(400).json({ error: 'product_id is required' })

    const parsedCashPrice = parseMonetaryAmount(cash_price)
    if (parsedCashPrice.status !== 'valid') {
      return res.status(400).json({
        error: parsedCashPrice.status === 'ambiguous'
          ? 'El formato del precio contado es ambiguo'
          : 'El precio contado debe ser un importe válido mayor que cero',
      })
    }
    const normalizedCashPrice = parsedCashPrice.normalizedValue
    const normalizedInstallmentsQuantity = normalizeNumericValue(installments_quantity)
    const normalizedInstallmentPrice = normalizeNumericValue(installment_price)

    const { data, error } = await analysisWriter
      .from('offers')
      .insert({
        product_id,
        supermarket: supermarket || 'Sin supermercado',
        cash_price: normalizedCashPrice,
        installments_quantity: normalizedInstallmentsQuantity,
        installment_price: normalizedInstallmentPrice,
      })
      .select()
      .single()

    if (error) {
      console.error('Error creating offer', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: error.message || 'Error creating offer' })
    }

    if (!skipPriceChangeRecording) {
      await recordPriceHistory({ productId: data.product_id, offerId: data.id, cashPrice: data.cash_price })
    }

    invalidateCatalogPageCache()
    res.json(data)
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: null })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.put('/offers/:id', requireAdmin, requireOfferCatalogWrite, async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'La administración de ofertas requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
    }
    const { id } = req.params 
    const {
      supermarket,
      cash_price,
      installments_quantity,
      installment_price,
      skipPriceChangeRecording = false,
    } = req.body || {}

    const parsedCashPrice = parseMonetaryAmount(cash_price)
    if (parsedCashPrice.status !== 'valid') {
      return res.status(400).json({
        error: parsedCashPrice.status === 'ambiguous'
          ? 'El formato del precio contado es ambiguo'
          : 'El precio contado debe ser un importe válido mayor que cero',
      })
    }
    const normalizedCashPrice = parsedCashPrice.normalizedValue
    const normalizedInstallmentsQuantity = normalizeNumericValue(installments_quantity)
    const normalizedInstallmentPrice = normalizeNumericValue(installment_price)

    const { data: previousOffer, error: previousError } = await analysisWriter
      .from('offers')
      .select('id, product_id, cash_price, supermarket')
      .eq('id', id)
      .single()
    if (previousError) return res.status(404).json({ error: 'Oferta no encontrada' })

    const { data, error } = await analysisWriter
      .from('offers')
      .update({
        supermarket,
        cash_price: normalizedCashPrice,
        installments_quantity: normalizedInstallmentsQuantity,
        installment_price: normalizedInstallmentPrice,
      })
      .eq('id', id)
      .select()
      .single()

    if (error) {
      console.error('Error updating offer', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: error.message || 'Error updating offer' })
    }

    const previousPrice = Number(previousOffer.cash_price)
    const updatedPrice = Number(data.cash_price)
    const priceChanged = !sameMoneyValue(previousOffer.cash_price, data.cash_price)

    if (!skipPriceChangeRecording && priceChanged) {
      await recordPriceHistory({ productId: data.product_id, offerId: data.id, cashPrice: data.cash_price, source: 'admin_edit' })
      const percentage = previousPrice > 0 && updatedPrice > 0
        ? ((updatedPrice - previousPrice) / previousPrice) * 100
        : 0
      const { error: logError } = await analysisWriter.from('price_update_log').insert({
        admin_username: req.admin,
        filters: { productId: data.product_id, offerId: data.id, supermarket: data.supermarket || previousOffer.supermarket || null, source: 'admin_edit' },
        percentage,
        products_updated: 1,
        changes: [{
          offerId: data.id,
          productId: data.product_id,
          previousCashPrice: previousPrice,
          updatedCashPrice: updatedPrice,
        }],
      })
      if (logError) return res.status(500).json({ error: 'Precio actualizado, pero no se pudo registrar la actualización' })
    } else if (skipPriceChangeRecording && priceChanged) {
      scheduleRelatedPriceStatusRefresh(data.product_id)
    }

    invalidateCatalogPageCache()
    res.json(data)
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: null })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.delete('/offers/:id', requireAdmin, requireOfferCatalogWrite, async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'La administración de ofertas requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
    }
    const { id } = req.params 
    const { data: offer, error: offerError } = await analysisWriter.from('offers').select('product_id').eq('id', id).maybeSingle()
    if (offerError) throw offerError
    const { error } = await supabaseAdmin.from('offers').delete().eq('id', id)
    if (error) {
      console.error('Error deleting offer', error)
      const capacityError = createPriceStatusQueueErrorPayload(error)
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(500).json({ error: error.message || 'Error deleting offer' })
    }
    invalidateCatalogPageCache()
    if (offer?.product_id) scheduleRelatedPriceStatusRefresh(offer.product_id)
    res.json({ success: true })
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: true })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.get('/admins', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('admins').select('id, username')
    if (error) {
      console.error('Error fetching admins', error)
      return res.status(500).json([])
    }
    res.json(data || [])
  } catch (e) {
    console.error(e)
    res.status(500).json([])
  }
})

app.get('/admin/price-history', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('price_history')
      .select('id, product_id, offer_id, observed_at, cash_price, source')
      .order('observed_at', { ascending: false })
      .limit(200)

    if (error) {
      console.error('Error fetching price history', error)
      return res.status(500).json({ error: 'Error fetching price history' })
    }

    const productIds = [...new Set((data || []).map((entry) => entry.product_id).filter(Boolean))]
    const offerIds = [...new Set((data || []).map((entry) => entry.offer_id).filter(Boolean))]
    const [{ data: products }, { data: offers }] = await Promise.all([
      productIds.length ? supabaseAdmin.from('products').select('id, name').in('id', productIds) : { data: [] },
      offerIds.length ? supabaseAdmin.from('offers').select('id, supermarket').in('id', offerIds) : { data: [] },
    ])
    const productsById = new Map((products || []).map((product) => [String(product.id), product]))
    const offersById = new Map((offers || []).map((offer) => [String(offer.id), offer]))

    res.json((data || []).map((entry) => ({
      ...entry,
      product_name: productsById.get(String(entry.product_id))?.name || 'Producto eliminado',
      supermarket: offersById.get(String(entry.offer_id))?.supermarket || 'Sin supermercado',
    })))
  } catch (error) {
    console.error('Error fetching price history', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.get('/admin/price-updates', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const { data, error } = await analysisWriter
      .from('price_update_log')
      .select('id, updated_at, admin_username, filters, filters_text:filters::text, percentage, products_updated, changes, changes_text:changes::text')
      .order('updated_at', { ascending: false })
      .limit(200)
    if (error) return res.status(500).json({ error: 'Error fetching price updates' })
    const logs = data || []
    try {
      res.json(await annotatePriceUpdateReversibility(supabaseAdmin, logs))
    } catch (reversibilityError) {
      console.error('Unable to verify price update reversibility', reversibilityError)
      res.json(logs.map((log) => {
        const safeLog = { ...log }
        delete safeLog.filters_text
        delete safeLog.changes_text
        return {
          ...safeLog,
          reversibility: { eligible: false, reason: 'No se pudo verificar el estado actual' },
        }
      }))
    }
  } catch (error) {
    console.error('Error fetching price updates', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.delete('/admin/price-updates/:id', requireAdmin, async (req, res) => {
  const logId = req.params.id
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(logId)) {
    return res.status(400).json({ code: 'invalid_price_update_id', error: 'El identificador del registro no es valido.' })
  }
  if (!supabaseAdmin) {
    return res.status(503).json({
      code: 'service_role_required',
      error: 'La operación requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.',
    })
  }

  try {
    const { data: result, error } = await supabaseAdmin.rpc('revert_price_update', { p_log_id: logId })
    if (error) {
      console.error('Price update revert RPC failed; outcome may be unknown', error)
      const capacityError = createPriceStatusQueueErrorPayload(error, { rolledBack: true })
      if (capacityError) return res.status(503).json(capacityError)
      return res.status(503).json({
        code: 'price_update_revert_result_unknown',
        error: 'No se pudo confirmar el resultado de la reversion. Verifica el registro antes de reintentar.',
        resultUnknown: true,
        operationId: logId,
      })
    }
    if (!result || typeof result.status !== 'string') {
      console.error('Price update revert RPC returned an invalid result', result)
      return res.status(502).json({
        code: 'price_update_revert_result_invalid',
        error: 'La respuesta de la reversion no tiene un formato reconocido.',
        resultUnknown: true,
        operationId: logId,
      })
    }

    const hasProgress = Number.isSafeInteger(result.restoredOfferCount)
      && Number.isSafeInteger(result.pendingOfferCount)
      && typeof result.partialRevert === 'boolean'
    const progress = hasProgress ? {
      partialRevert: result.partialRevert,
      restoredOfferCount: result.restoredOfferCount,
      pendingOfferCount: result.pendingOfferCount,
      ...(Number.isSafeInteger(result.offerId) ? { offerId: result.offerId } : {}),
    } : {}

    if (['reverted', 'price_update_history_failed', 'price_update_revert_failed'].includes(result.status) && !hasProgress) {
      console.error('Price update revert RPC omitted required atomic progress fields', result)
      return res.status(502).json({
        code: 'price_update_revert_result_invalid',
        error: 'La respuesta de la reversión no contiene el progreso requerido.',
        resultUnknown: true,
        operationId: logId,
      })
    }

    if (result.status === 'reverted') {
      invalidateCatalogPageCache()
      return res.json({ success: true, ...progress })
    }
    if (result.status === 'not_found') {
      return res.status(404).json({ code: 'price_update_not_found', error: 'No se encontro el registro.' })
    }
    if (result.status === 'not_reversible') {
      return res.status(409).json({ code: 'price_update_not_reversible', error: 'El registro no contiene cambios reversibles validos.' })
    }
    if (result.status === 'price_update_stale') {
      return res.status(409).json({
        code: 'price_update_stale',
        error: 'El precio actual ya no coincide con el precio registrado; no se realizo la reversion.',
        ...progress,
      })
    }
    if (result.status === 'catalog_maintenance') {
      const blockedSupermarkets = result.blockedSupermarket
        ? [result.blockedSupermarket]
        : Array.isArray(result.blockedSupermarkets) ? result.blockedSupermarkets : []
      return res.status(503).json({
        code: 'catalog_maintenance',
        error: 'La reversion afecta supermercados pausados por mantenimiento.',
        blockedSupermarkets,
        ...progress,
      })
    }
    if (result.status === 'price_update_history_failed') {
      console.error('Price history insertion failed during atomic price update revert', {
        operationId: logId,
        sqlState: result.sqlState,
        message: result.message,
        detail: result.detail,
        offerId: result.offerId,
      })
      return res.status(500).json({
        code: 'price_update_history_failed',
        error: 'No se completo la reversion: la transaccion revirtio los cambios y conservo el registro original.',
        ...progress,
      })
    }
    if (result.status === 'price_update_revert_failed') {
      console.error('Atomic price update revert failed', result)
      return res.status(500).json({
        code: 'price_update_revert_failed',
        error: 'La transaccion de reversion fallo y no se confirmo ningun cambio parcial.',
        ...progress,
      })
    }

    console.error('Price update revert RPC returned an unknown status', result)
    return res.status(502).json({
      code: 'price_update_revert_result_invalid',
      error: 'La respuesta de la reversion no tiene un estado reconocido.',
      resultUnknown: true,
      operationId: logId,
    })
  } catch (error) {
    console.error('Error calling atomic price update revert', error)
    return res.status(503).json({
      code: 'price_update_revert_result_unknown',
      error: 'No se pudo confirmar el resultado de la reversion. Verifica el registro antes de reintentar.',
      resultUnknown: true,
      operationId: logId,
    })
  }
})
app.post('/admins', requireAdmin, async (req, res) => {
  try {
    const { username, password } = req.body || {}
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' })
    const existing = await supabaseAdmin.from('admins').select('id').eq('username', username).single()
    if (existing.error && existing.error.code !== 'PGRST116') {
      console.error('Error checking admin', existing.error)
      return res.status(500).json({ error: 'Error checking admin' })
    }
    if (existing.data) return res.status(400).json({ error: 'Admin already exists' })
    const passwordHash = await bcrypt.hash(password, 12)
    const { data, error } = await supabaseAdmin.from('admins').insert({ username, password: passwordHash }).select('id, username').single()
    if (error) {
      console.error('Error creating admin', error)
      return res.status(500).json({ error: 'Error creating admin' })
    }
    res.json(data)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

app.post('/login', customerLoginIpRateLimit, async (req, res) => {
  try {
    const { username, password } = req.body || {}
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' })
    let adminAuthDatabase
    try {
      adminAuthDatabase = getAdminAuthDatabase({
        serviceRoleDatabase: supabaseAdmin,
        publicDatabase: supabase,
      })
    } catch {
      return res.status(503).json({ error: 'Admin login requires private server access.' })
    }
    const normalizedUsername = String(username).trim()
    let adminProfile = null
    if (supabaseAdmin) {
      const { data: profile, error: profileError } = await supabaseAdmin
        .from('customer_profiles')
        .select('user_id, username, email, role')
        .eq('username', normalizedUsername.toLowerCase())
        .maybeSingle()
      if (profileError) {
        console.error('Error checking registered admin account', profileError)
        return res.status(500).json({ error: 'Unable to verify admin credentials' })
      }
      adminProfile = profile
    }

    let authenticatedAdmin = ''
    if (adminProfile) {
      if (adminProfile.role !== 'administrator') {
        return res.status(401).json({ error: 'Invalid credentials' })
      }
      const { data: authData, error: authError } = await createCustomerAuthClient().auth.signInWithPassword({
        email: adminProfile.email,
        password,
      })
      if (authError || !authData.session) {
        return res.status(401).json({ error: 'Invalid credentials' })
      }
      authenticatedAdmin = adminProfile.username
    } else {
      const { data, error } = await adminAuthDatabase.from('admins').select('username, password').eq('username', normalizedUsername).maybeSingle()
      if (error) {
        console.error('Error looking up admin during login', error)
        return res.status(500).json({ error: 'Unable to verify admin credentials' })
      }
      const isEmptyAdminTable = !data
      const isLocalDefaultLogin = process.env.NODE_ENV !== 'production'
        && isEmptyAdminTable
        && normalizedUsername === (process.env.ADMIN_DEV_USERNAME || 'admin')
        && password === (process.env.ADMIN_DEV_PASSWORD || '1234')
      authenticatedAdmin = data?.username || (isLocalDefaultLogin ? normalizedUsername : '')
      if (data) {
        const isBcryptHash = data.password?.startsWith('$2')
        const validPassword = isBcryptHash
          ? await bcrypt.compare(password, data.password)
          : data.password === password
        if (!validPassword) return res.status(401).json({ error: 'Invalid credentials' })
        if (!isBcryptHash && supabaseAdmin) {
          await supabaseAdmin.from('admins').update({ password: await bcrypt.hash(password, 12) }).eq('username', normalizedUsername)
        }
      } else if (!isLocalDefaultLogin) {
        if (!supabaseAdmin) {
          return res.status(503).json({ error: 'Admin account login requires SUPABASE_SERVICE_ROLE_KEY' })
        }
        return res.status(401).json({ error: 'Invalid credentials' })
      }
    }
    const token = createAdminToken(authenticatedAdmin)
    if (!token) return res.status(503).json({ error: 'ADMIN_SESSION_SECRET is not configured' })
    res.json({ success: true, token })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

function createCustomerAuthClient() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
    auth: {
      // Recovery emails are issued by the backend, so a PKCE verifier cannot be
      // persisted in the browser that later opens the email link.
      flowType: 'implicit',
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  })
}

async function getCustomerProfile(user) {
  const { data, error } = await supabaseAdmin
    .from('customer_profiles')
    .select('username, email, role, supermarket_id')
    .eq('user_id', user.id)
    .maybeSingle()
  if (error) throw error
  return data || {
    username: user.user_metadata?.username || '',
    email: user.email || '',
    role: 'customer',
  }
}

function sendCustomerAuthUnavailable(res, error) {
  console.error('Customer auth profile error', error)
  return res.status(503).json({ error: 'La autenticación de clientes no está lista. Aplica la migración de perfiles en Supabase.' })
}

function requireCustomerAuthStorage(res) {
  if (supabaseAdmin) return true
  res.status(503).json({ error: 'La autenticación de clientes requiere SUPABASE_SERVICE_ROLE_KEY configurada en el backend.' })
  return false
}

function getPasswordRecoveryRedirectUrl(accountType) {
  const frontendUrl = getFrontendUrl()
  const redirectUrl = new URL('/restablecer-contrasena', frontendUrl)
  redirectUrl.searchParams.set('account', accountType)
  return redirectUrl.toString()
}

app.post('/auth/customer-password-reset', customerPasswordResetIpRateLimit, async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const identifier = String(req.body?.identifier || '').trim()
    if (!identifier) return res.status(400).json({ error: 'Ingresa tu correo o nombre de usuario.' })

    let email = identifier.toLowerCase()
    if (!email.includes('@')) {
      const { data: profile, error } = await supabaseAdmin
        .from('customer_profiles')
        .select('email')
        .eq('username', email)
        .maybeSingle()
      if (error) {
        console.error('Customer password recovery lookup failed', error)
        return res.status(500).json({ error: 'No se pudo procesar la solicitud.' })
      }
      email = profile?.email || ''
    }
    if (email) {
      const redirectTo = getPasswordRecoveryRedirectUrl('customer')
      const { error } = await createCustomerAuthClient().auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : {})
      if (error) {
        console.error('Customer password recovery email failed', error)
        const failure = getPasswordRecoveryFailure(error)
        return res.status(failure.status).json({ error: failure.message })
      }
    }
    res.json({ message: 'Si existe una cuenta asociada, recibirás un correo con instrucciones para recuperar tu contraseña.' })
  } catch (error) {
    console.error('Customer password recovery failed', error)
    res.status(500).json({ error: 'No se pudo procesar la solicitud.' })
  }
})

app.post('/auth/admin-password-reset', customerPasswordResetIpRateLimit, async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const email = String(req.body?.email || '').trim().toLowerCase()
    if (!email) return res.status(400).json({ error: 'Ingresa el correo asociado a la cuenta administradora.' })

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('customer_profiles')
      .select('email')
      .eq('email', email)
      .eq('role', 'administrator')
      .maybeSingle()
    if (profileError) {
      console.error('Admin password recovery lookup failed', profileError)
      return res.status(500).json({ error: 'No se pudo procesar la solicitud.' })
    }

    if (profile?.email) {
      const redirectTo = getPasswordRecoveryRedirectUrl('admin')
      const { error } = await createCustomerAuthClient().auth.resetPasswordForEmail(profile.email, redirectTo ? { redirectTo } : {})
      if (error) {
        console.error('Admin password recovery email failed', error)
        const failure = getPasswordRecoveryFailure(error)
        return res.status(failure.status).json({ error: failure.message })
      }
    }
    res.json({ message: 'Si el correo corresponde a una cuenta administradora, recibirás un mensaje con instrucciones.' })
  } catch (error) {
    console.error('Admin password recovery failed', error)
    res.status(500).json({ error: 'No se pudo procesar la solicitud.' })
  }
})

app.post('/auth/password-update', customerPasswordResetIpRateLimit, async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const accessToken = String(req.body?.accessToken || '')
    const tokenHash = String(req.body?.tokenHash || '')
    const password = String(req.body?.password || '')
    if (!accessToken && !tokenHash) return res.status(400).json({ error: 'El enlace de recuperación no es válido.' })
    if (!/^[a-zA-Z0-9]{4,}$/.test(password)) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 4 caracteres alfanuméricos.' })
    }

    const authClient = createCustomerAuthClient()
    const { data: authData, error: authError } = accessToken
      ? await authClient.auth.getUser(accessToken)
      : await authClient.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' })
    if (authError || !authData.user) return res.status(401).json({ error: 'El enlace venció o ya no es válido. Solicita uno nuevo.' })

    const { error } = await supabaseAdmin.auth.admin.updateUserById(authData.user.id, { password })
    if (error) {
      console.error('Password update failed', error)
      return res.status(503).json({ error: 'No se pudo actualizar la contraseña.' })
    }
    res.json({ success: true })
  } catch (error) {
    console.error('Password update failed', error)
    res.status(500).json({ error: 'No se pudo actualizar la contraseña.' })
  }
})

app.post('/auth/customer-register', async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const username = String(req.body?.username || '').trim().toLowerCase()
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    if (!/^[a-z0-9]{6,32}$/.test(username)) {
      return res.status(400).json({ error: 'El usuario debe tener entre 6 y 32 caracteres alfanuméricos.' })
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' })
    }
    if (!/^[a-zA-Z0-9]{8,}$/.test(password)) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres alfanuméricos.' })
    }

    let existingProfile
    try {
      const result = await supabaseAdmin
        .from('customer_profiles')
        .select('user_id')
        .eq('username', username)
        .maybeSingle()
      if (result.error) return sendCustomerAuthUnavailable(res, result.error)
      existingProfile = result.data
    } catch (error) {
      return sendCustomerAuthUnavailable(res, error)
    }
    if (existingProfile) return res.status(409).json({ error: 'Este usuario ya se encuentra registrado.' })

    const authClient = createCustomerAuthClient()
    const emailRedirectTo = getCustomerConfirmationRedirectUrl()
    const { data, error } = await authClient.auth.signUp({
      email,
      password,
      options: {
        data: { username },
        emailRedirectTo,
      },
    })
    if (error) {
      const normalizedMessage = String(error.message || '').toLowerCase()
      if (
        ['email_exists', 'user_already_exists'].includes(error.code)
        || normalizedMessage.includes('already registered')
        || normalizedMessage.includes('already been registered')
        || normalizedMessage.includes('already exists')
      ) {
        return res.status(409).json({ error: 'Este correo ya se encuentra registrado.' })
      }
      if (normalizedMessage.includes('database error saving new user')) {
        return res.status(503).json({ error: 'No se pudo crear el perfil. Verifica la migración de perfiles en Supabase.' })
      }
      return res.status(400).json({ error: error.message || 'No se pudo crear la cuenta.' })
    }
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return res.status(409).json({ error: 'Este correo ya se encuentra registrado.' })
    }

    res.status(201).json({
      session: data.session,
      user: data.user,
      confirmationRequired: !data.session,
    })
  } catch (error) {
    console.error('Customer registration failed', error)
    res.status(500).json({ error: 'No se pudo completar el registro.' })
  }
})

app.post('/auth/customer-login', customerLoginIpRateLimit, async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const identifier = String(req.body?.identifier || '').trim()
    const password = String(req.body?.password || '')
    if (!identifier || !password) return res.status(400).json({ error: 'Ingresa tus credenciales.' })

    let email = identifier
    if (!identifier.includes('@')) {
      if (!/^[a-zA-Z0-9]{1,32}$/.test(identifier)) {
        return res.status(401).json({ error: 'Credenciales inválidas.' })
      }
      const { data: profile, error: profileError } = await supabaseAdmin
        .from('customer_profiles')
        .select('email')
        .eq('username', identifier.toLowerCase())
        .maybeSingle()
      if (profileError) {
        return sendCustomerAuthUnavailable(res, profileError)
      }
      if (!profile?.email) return res.status(401).json({ error: 'Credenciales inválidas.' })
      email = profile.email
    }

    const authClient = createCustomerAuthClient()
    const { data, error } = await authClient.auth.signInWithPassword({ email, password })
    if (error || !data.session) return res.status(401).json({ error: 'Credenciales inválidas.' })
    res.json({ session: data.session, profile: await getCustomerProfile(data.user) })
  } catch (error) {
    console.error('Customer login failed', error)
    return sendCustomerAuthUnavailable(res, error)
  }
})

app.post('/auth/customer-refresh', async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const refreshToken = String(req.body?.refreshToken || '')
    if (!refreshToken) return res.status(400).json({ error: 'Refresh token required' })
    const { data, error } = await createCustomerAuthClient().auth.refreshSession({ refresh_token: refreshToken })
    if (error || !data.session) return res.status(401).json({ error: 'La sesión expiró. Inicia sesión nuevamente.' })
    res.json({ session: data.session, profile: await getCustomerProfile(data.user) })
  } catch (error) {
    return sendCustomerAuthUnavailable(res, error)
  }
})

app.get('/auth/customer-session', async (req, res) => {
  try {
    if (!requireCustomerAuthStorage(res)) return
    const accessToken = req.headers.authorization?.replace(/^Bearer\s+/i, '')
    if (!accessToken) return res.status(401).json({ error: 'Authentication required' })
    const { data, error } = await createCustomerAuthClient().auth.getUser(accessToken)
    if (error || !data.user) return res.status(401).json({ error: 'Invalid session' })
    res.json({ user: data.user, profile: await getCustomerProfile(data.user) })
  } catch (error) {
    return sendCustomerAuthUnavailable(res, error)
  }
})

async function requireCustomerAuth(req, res, next) {
  const accessToken = req.headers.authorization?.replace(/^Bearer\s+/i, '')
  if (!accessToken) return res.status(401).json({ error: 'Inicia sesión para continuar.' })

  try {
    const { data, error } = await createCustomerAuthClient().auth.getUser(accessToken)
    if (error || !data.user) return res.status(401).json({ error: 'La sesión no es válida. Inicia sesión nuevamente.' })
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({ error: 'Las operaciones de cuenta requieren configuración privada del servidor.' })
    }
    req.customerUser = data.user
    return next()
  } catch (error) {
    console.error('Customer authentication failed', error)
    return res.status(503).json({ error: 'No se pudo verificar la sesión. Inténtalo nuevamente.' })
  }
}

app.post('/auth/admin-session', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  try {
    const profile = await getCustomerProfile(req.customerUser)
    if (profile.role !== 'administrator') {
      return res.status(403).json({ error: 'Esta cuenta no tiene permisos de administrador.' })
    }
    const username = String(profile.username || '').trim()
    if (!username) {
      return res.status(403).json({ error: 'No se pudo validar el usuario administrador.' })
    }
    const token = createAdminToken(username)
    if (!token) {
      return res.status(503).json({ error: 'La sesión administrativa no está configurada en el servidor.' })
    }
    return res.json({ token, username })
  } catch (error) {
    console.error('Admin session creation failed', error)
    return sendCustomerAuthUnavailable(res, error)
  }
})

app.get('/customer/users', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  const search = String(req.query.search || '').trim()
  if (search.length < 2) return res.json([])

  try {
    const { data: profiles, error: profilesError } = await analysisWriter
      .from('customer_profiles')
      .select('user_id, username, role')
      .in('role', ['customer', 'administrator'])
      .neq('user_id', req.customerUser.id)
      .ilike('username', `%${search.replace(/[\\%_]/g, '\\$&')}%`)
      .limit(50)
    if (profilesError) throw profilesError

    const customers = (profiles || [])
      .map((profile) => ({ userId: profile.user_id, username: profile.username }))
      .sort((first, second) => first.username.localeCompare(second.username))
    return res.json(customers)
  } catch (error) {
    console.error('Customer user search failed', error)
    return res.status(503).json({ error: 'No se pudieron buscar usuarios.' })
  }
})

app.get('/customer/notifications', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  try {
    const [{ data: invitations, error: invitationsError }, { data: activities, error: activitiesError }] = await Promise.all([
      analysisWriter
        .from('shared_shopping_list_invitations')
        .select('id, list_id, inviter_user_id, created_at')
        .eq('invitee_user_id', req.customerUser.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false }),
      analysisWriter
        .from('shared_shopping_list_activity_notifications')
        .select('id, list_id, list_name, actor_user_id, action, item_name, created_at')
        .eq('recipient_user_id', req.customerUser.id)
        .neq('actor_user_id', req.customerUser.id)
        .is('read_at', null)
        .order('created_at', { ascending: false }),
    ])
    if (invitationsError) throw invitationsError
    if (activitiesError) throw activitiesError

    const pendingInvitations = invitations || []
    const pendingActivities = activities || []
    if (!pendingInvitations.length && !pendingActivities.length) return res.json([])

    const inviterIds = [...new Set(pendingInvitations.map((invitation) => invitation.inviter_user_id))]
    const actorIds = [...new Set(pendingActivities.map((activity) => activity.actor_user_id))]
    const listIds = [...new Set(pendingInvitations.map((invitation) => invitation.list_id))]
    const [{ data: lists, error: listsError }, { data: profiles, error: profilesError }] = await Promise.all([
      listIds.length
        ? analysisWriter.from('shared_shopping_lists').select('id, name').in('id', listIds)
        : Promise.resolve({ data: [], error: null }),
      [...new Set([...inviterIds, ...actorIds])].length
        ? analysisWriter.from('customer_profiles').select('user_id, username').in('user_id', [...new Set([...inviterIds, ...actorIds])])
        : Promise.resolve({ data: [], error: null }),
    ])
    if (listsError) throw listsError
    if (profilesError) throw profilesError

    const listNames = new Map((lists || []).map((list) => [list.id, list.name]))
    const usernames = new Map((profiles || []).map((profile) => [profile.user_id, profile.username]))
    return res.json([
      ...pendingInvitations.map((invitation) => ({
        id: invitation.id,
        type: 'invitation',
        listId: invitation.list_id,
        listName: listNames.get(invitation.list_id) || 'Lista compartida',
        inviterUsername: usernames.get(invitation.inviter_user_id) || 'Usuario',
        createdAt: invitation.created_at,
      })),
      ...pendingActivities.map((activity) => ({
        id: activity.id,
        type: 'activity',
        listId: activity.list_id,
        listName: activity.list_name,
        actorUsername: usernames.get(activity.actor_user_id) || 'Usuario',
        action: activity.action,
        itemName: activity.item_name,
        createdAt: activity.created_at,
      })),
    ].sort((first, second) => new Date(second.createdAt) - new Date(first.createdAt)))
  } catch (error) {
    console.error('Customer notifications fetch failed', error)
    return res.status(503).json({ error: 'No se pudieron cargar las notificaciones.' })
  }
})

app.post('/customer/push-token', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
  if (!token || token.length > 4096) {
    return res.status(400).json({ error: 'El token de notificaciones no es válido.' })
  }

  try {
    const { error } = await analysisWriter
      .from('customer_push_tokens')
      .upsert({
        token,
        user_id: req.customerUser.id,
        platform: 'android',
        updated_at: new Date().toISOString(),
      })
    if (error) throw error
    return res.status(204).end()
  } catch (error) {
    console.error('Android push token registration failed', error)
    return res.status(503).json({ error: 'No se pudo registrar el dispositivo para notificaciones.' })
  }
})

app.delete('/customer/push-token', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
  if (!token || token.length > 4096) {
    return res.status(400).json({ error: 'El token de notificaciones no es válido.' })
  }

  try {
    const { error } = await analysisWriter
      .from('customer_push_tokens')
      .delete()
      .eq('token', token)
      .eq('user_id', req.customerUser.id)
    if (error) throw error
    return res.status(204).end()
  } catch (error) {
    console.error('Android push token removal failed', error)
    return res.status(503).json({ error: 'No se pudo quitar el dispositivo de las notificaciones.' })
  }
})

app.delete('/customer/notifications/:notificationId', customerNotificationDeleteIpRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.notificationId)) {
    return res.status(400).json({ error: 'La notificación no es válida.' })
  }

  try {
    const { data, error } = await analysisWriter
      .from('shared_shopping_list_activity_notifications')
      .delete()
      .eq('id', req.params.notificationId)
      .eq('recipient_user_id', req.customerUser.id)
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: 'La notificación ya no está disponible.' })
    return res.status(204).end()
  } catch (error) {
    console.error('Shared-list notification deletion failed', error)
    return res.status(503).json({ error: 'No se pudo eliminar la notificación.' })
  }
})

app.delete('/customer/notifications', customerNotificationDeleteIpRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  try {
    const [activityResult, invitationResult] = await Promise.all([
      analysisWriter
        .from('shared_shopping_list_activity_notifications')
        .delete()
        .eq('recipient_user_id', req.customerUser.id)
        .select('id'),
      analysisWriter
        .from('shared_shopping_list_invitations')
        .delete()
        .eq('invitee_user_id', req.customerUser.id)
        .eq('status', 'pending')
        .select('id'),
    ])
    if (activityResult.error) throw activityResult.error
    if (invitationResult.error) throw invitationResult.error
    return res.json({
      deletedCount: (activityResult.data || []).length + (invitationResult.data || []).length,
    })
  } catch (error) {
    console.error('Customer notifications bulk deletion failed', error)
    return res.status(503).json({ error: 'No se pudieron eliminar todas las notificaciones.' })
  }
})

app.post('/customer/notifications/:notificationId/read', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.notificationId)) {
    return res.status(400).json({ error: 'La notificación no es válida.' })
  }

  try {
    const { data, error } = await analysisWriter
      .from('shared_shopping_list_activity_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', req.params.notificationId)
      .eq('recipient_user_id', req.customerUser.id)
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: 'La notificación ya no está disponible.' })
    return res.json({ success: true })
  } catch (error) {
    console.error('Shared-list notification read failed', error)
    return res.status(503).json({ error: 'No se pudo marcar la notificación como leída.' })
  }
})

app.post('/customer/notifications/:notificationId/accept', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.notificationId)) {
    return res.status(400).json({ error: 'La invitación no es válida.' })
  }

  try {
    const { data: invitation, error: invitationError } = await analysisWriter
      .from('shared_shopping_list_invitations')
      .select('id, list_id, status')
      .eq('id', req.params.notificationId)
      .eq('invitee_user_id', req.customerUser.id)
      .maybeSingle()
    if (invitationError) throw invitationError
    if (!invitation || invitation.status === 'declined') {
      return res.status(404).json({ error: 'La invitación ya no está disponible.' })
    }

    if (invitation.status === 'pending') {
      const { data: acceptedInvitation, error: acceptanceError } = await analysisWriter
        .from('shared_shopping_list_invitations')
        .update({ status: 'accepted', responded_at: new Date().toISOString() })
        .eq('id', invitation.id)
        .eq('invitee_user_id', req.customerUser.id)
        .eq('status', 'pending')
        .select('id')
        .maybeSingle()
      if (acceptanceError) throw acceptanceError
      if (!acceptedInvitation) {
        const { data: currentInvitation, error: verificationError } = await analysisWriter
          .from('shared_shopping_list_invitations')
          .select('status')
          .eq('id', invitation.id)
          .eq('invitee_user_id', req.customerUser.id)
          .maybeSingle()
        if (verificationError) throw verificationError
        if (currentInvitation?.status !== 'accepted') {
          return res.status(404).json({ error: 'La invitación ya no está disponible.' })
        }
      }
    }

    const existingMembership = await isSharedListMember(invitation.list_id, req.customerUser.id)
    const { error: membershipError } = await analysisWriter
      .from('shared_shopping_list_members')
      .upsert(
        { list_id: invitation.list_id, user_id: req.customerUser.id, role: 'member' },
        { onConflict: 'list_id,user_id', ignoreDuplicates: true },
      )
    if (membershipError) throw membershipError

    const { data: list, error: listError } = await analysisWriter
      .from('shared_shopping_lists')
      .select('id, name')
      .eq('id', invitation.list_id)
      .maybeSingle()
    if (listError) throw listError
    if (!list) {
      return res.status(404).json({ error: 'La lista compartida ya no está disponible.' })
    }
    if (!existingMembership) {
      await notifySharedListActivitySafely(invitation.list_id, req.customerUser.id, 'member_joined')
    }
    return res.json(list)
  } catch (error) {
    console.error('Shared-list invitation acceptance failed', error)
    return res.status(503).json({ error: 'No se pudo aceptar la invitación. Inténtalo nuevamente.' })
  }
})

app.post('/customer/notifications/:notificationId/decline', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.notificationId)) {
    return res.status(400).json({ error: 'La invitación no es válida.' })
  }

  try {
    const { data, error } = await analysisWriter
      .from('shared_shopping_list_invitations')
      .update({ status: 'declined', responded_at: new Date().toISOString() })
      .eq('id', req.params.notificationId)
      .eq('invitee_user_id', req.customerUser.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: 'La invitación ya no está disponible.' })
    return res.json({ success: true })
  } catch (error) {
    console.error('Shared-list invitation decline failed', error)
    return res.status(503).json({ error: 'No se pudo rechazar la invitación. Inténtalo nuevamente.' })
  }
})

app.get('/customer/favorites', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  try {
    const { data, error } = await analysisWriter
      .from('customer_favorites')
      .select('product_id')
      .eq('user_id', req.customerUser.id)
      .order('created_at', { ascending: false })
    if (error) throw error
    return res.json({ ids: (data || []).map((favorite) => String(favorite.product_id)) })
  } catch (error) {
    console.error('Customer favorites fetch failed', error)
    return res.status(503).json({ error: 'No se pudieron cargar los favoritos. Verifica que la migración de favoritos esté aplicada en Supabase.' })
  }
})

app.post('/customer/price-reports', customerPriceReportIpRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const reportType = String(req.body?.reportType || '')
  const productName = String(req.body?.productName || '').trim()
  const storeName = String(req.body?.storeName || '').trim()
  const reportedPrice = Number(req.body?.reportedPrice)
  const city = String(req.body?.city || '').trim()
  const comments = String(req.body?.comments || '').trim()
  const validReportTypes = new Set(['oferta', 'sobreprecio', 'actualizacion'])

  if (!validReportTypes.has(reportType)) {
    return res.status(400).json({ error: 'Selecciona un tipo de reporte válido.' })
  }
  if (!productName || productName.length > 160) {
    return res.status(400).json({ error: 'El producto debe tener entre 1 y 160 caracteres.' })
  }
  if (!storeName || storeName.length > 120) {
    return res.status(400).json({ error: 'El comercio debe tener entre 1 y 120 caracteres.' })
  }
  if (!Number.isFinite(reportedPrice) || reportedPrice <= 0 || reportedPrice > 1000000000) {
    return res.status(400).json({ error: 'Ingresa un precio válido mayor que cero.' })
  }
  if (!city || city.length > 100 || comments.length > 1000) {
    return res.status(400).json({ error: 'La localidad o los detalles adicionales no son válidos.' })
  }

  try {
    const profile = await getCustomerProfile(req.customerUser)
    const reporterUsername = String(profile.username || req.customerUser.user_metadata?.username || '').trim()
    const reporterEmail = String(profile.email || req.customerUser.email || '').trim()
    const { data, error } = await supabaseAdmin
      .from('price_reports')
      .insert({
        reporter_user_id: req.customerUser.id,
        reporter_username: reporterUsername || reporterEmail || 'Usuario',
        reporter_email: reporterEmail,
        report_type: reportType,
        product_name: productName,
        store_name: storeName,
        reported_price: reportedPrice,
        city,
        comments,
      })
      .select('id, created_at')
      .single()
    if (error) throw error
    return res.status(201).json({ report: data })
  } catch (error) {
    console.error('Price report submission failed', error)
    return res.status(503).json({ error: 'No se pudo guardar el reporte. Verifica que la migración de reportes esté aplicada.' })
  }
})

app.get('/admin/price-reports', requireAdmin, async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: 'La consulta de reportes requiere SUPABASE_SERVICE_ROLE_KEY.' })
  }

  try {
    const { data, count, error } = await supabaseAdmin
      .from('price_reports')
      .select('id, reporter_user_id, reporter_username, reporter_email, report_type, product_name, store_name, reported_price, city, comments, status, created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .limit(500)
    if (error) throw error
    return res.json({ reports: data || [], totalCount: count || 0 })
  } catch (error) {
    console.error('Admin price reports fetch failed', error)
    return res.status(503).json({ error: 'No se pudieron cargar los reportes. Verifica que la migración de reportes esté aplicada.' })
  }
})

app.post('/customer/favorites', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const productId = String(req.body?.productId || '')
  if (!/^[1-9]\d*$/.test(productId)) {
    return res.status(400).json({ error: 'El identificador del producto no es válido.' })
  }

  try {
    const { error } = await analysisWriter
      .from('customer_favorites')
      .upsert(
        { user_id: req.customerUser.id, product_id: productId },
        { onConflict: 'user_id,product_id', ignoreDuplicates: true },
      )
    if (error) throw error
    return res.status(201).json({ success: true })
  } catch (error) {
    console.error('Customer favorite save failed', error)
    return res.status(503).json({ error: 'No se pudo guardar el favorito. Verifica que la migración de favoritos esté aplicada en Supabase.' })
  }
})

app.delete('/customer/favorites/:productId', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const productId = String(req.params.productId || '')
  if (!/^[1-9]\d*$/.test(productId)) {
    return res.status(400).json({ error: 'El identificador del producto no es válido.' })
  }

  try {
    const { error } = await analysisWriter
      .from('customer_favorites')
      .delete()
      .eq('user_id', req.customerUser.id)
      .eq('product_id', productId)
    if (error) throw error
    return res.json({ success: true })
  } catch (error) {
    console.error('Customer favorite removal failed', error)
    return res.status(503).json({ error: 'No se pudo quitar el favorito. Verifica que la migración de favoritos esté aplicada en Supabase.' })
  }
})

async function requireBusinessStore(req, res, next) {
  try {
    const { data: profile, error: profileError } = await analysisReader
      .from('customer_profiles')
      .select('role, supermarket_id')
      .eq('user_id', req.customerUser.id)
      .maybeSingle()
    if (profileError) throw profileError
    if (!['business', 'administrator'].includes(profile?.role)) {
      return res.status(403).json({ error: 'Esta función está disponible solo para cuentas comerciales.' })
    }
    const adminStoreId = String(req.headers['x-admin-store-id'] || '')
    const selectedStoreId = profile.role === 'administrator' ? adminStoreId : profile.supermarket_id
    if (profile.role === 'administrator' && !selectedStoreId) {
      return res.status(400).json({ error: 'Selecciona un supermercado para gestionar.' })
    }
    if (!selectedStoreId) {
      return res.status(409).json({ error: 'Tu cuenta comercial todavía no tiene un supermercado asignado. Contacta a administración.' })
    }

    const { data: store, error: storeError } = await analysisReader
      .from('supermarkets')
      .select('id, name')
      .eq('id', selectedStoreId)
      .maybeSingle()
    if (storeError) throw storeError
    if (!store) {
      return res.status(409).json({ error: 'El supermercado asignado ya no está disponible. Contacta a administración.' })
    }

    req.businessStore = store
    return next()
  } catch (error) {
    console.error('Business catalog authorization failed', error)
    return res.status(503).json({ error: 'No se pudo verificar la asignación comercial.' })
  }
}

function requireBusinessCatalogWrite(req, res, next) {
  const supermarket = req.businessStore?.name
  if (typeof supermarket !== 'string' || !supermarket.trim()) {
    return res.status(503).json({
      code: 'catalog_maintenance_check_failed',
      error: 'No se pudo determinar de forma segura el supermercado asignado.',
    })
  }
  if (isCatalogWriteBlocked(supermarket)) {
    return res.status(503).json({
      code: 'catalog_maintenance',
      error: `Las escrituras de ${supermarket} están pausadas temporalmente por mantenimiento de catálogo.`,
      blockedSupermarkets: [supermarket],
    })
  }
  return next()
}

app.get('/business/stores', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  try {
    const profile = await getCustomerProfile(req.customerUser)
    if (profile.role !== 'administrator') {
      return res.status(403).json({ error: 'Solo las cuentas administradoras pueden elegir un supermercado.' })
    }
    const { data, error } = await analysisReader
      .from('supermarkets')
      .select('id, name')
      .order('name', { ascending: true })
    if (error) throw error
    return res.json({ stores: data || [] })
  } catch (error) {
    console.error('Business store options could not be loaded', error)
    return res.status(503).json({ error: 'No se pudieron cargar los supermercados disponibles.' })
  }
})

app.get('/admin/business-accounts', requireAdmin, requireServiceRole, async (req, res) => {
  try {
    const accounts = []
    const batchSize = 1000
    for (let offset = 0; ; offset += batchSize) {
      const { data, error } = await analysisWriter
        .from('customer_profiles')
        .select('user_id, username, email, role, supermarket_id')
        .order('username', { ascending: true })
        .range(offset, offset + batchSize - 1)
      if (error) throw error
      accounts.push(...(data || []))
      if ((data || []).length < batchSize) break
    }
    return res.json(accounts)
  } catch (error) {
    console.error('Business account listing failed', error)
    return res.status(503).json({ error: 'No se pudieron cargar las cuentas. Verifica la migración del catálogo comercial.' })
  }
})

app.get('/admin/customer-accounts', requireAdmin, async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: 'La administración de cuentas requiere SUPABASE_SERVICE_ROLE_KEY en el backend.' })
  }

  const search = String(req.query.search || '').trim().slice(0, 100).replace(/[%_*(),\\]/g, '')
  const requestedPage = Number(req.query.page || 1)
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0
    ? Math.min(requestedPage, 1000000)
    : 1
  const pageSize = 50

  try {
    let query = supabaseAdmin
      .from('customer_profiles')
      .select('user_id, username, email, role, created_at', { count: 'exact' })
      .order('username', { ascending: true })
      .range((page - 1) * pageSize, page * pageSize - 1)
    if (search) {
      const searchTerms = search.split(/\s+/).filter(Boolean)
      const termFilters = searchTerms.map((term) => (
        `or(username.ilike.%${term}%,email.ilike.%${term}%)`
      ))
      query = query.or(`and(${termFilters.join(',')})`)
    }
    const { data, error, count } = await query
    if (error) throw error
    return res.json({
      accounts: data || [],
      total: count || 0,
      page,
      pageSize,
    })
  } catch (error) {
    console.error('Registered customer account listing failed', error)
    return res.status(503).json({ error: 'No se pudieron cargar las cuentas registradas.' })
  }
})

app.put('/admin/customer-accounts/:userId', requireAdmin, async (req, res) => {
  const userId = String(req.params.userId || '')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return res.status(400).json({ error: 'La cuenta seleccionada no es válida.' })
  }

  const role = String(req.body?.role || '')
  if (!['customer', 'administrator', 'business'].includes(role)) {
    return res.status(400).json({ error: 'El tipo de cuenta no es válido.' })
  }
  if (!supabaseAdmin) {
    return res.status(503).json({ error: 'La administración de cuentas requiere SUPABASE_SERVICE_ROLE_KEY en el backend.' })
  }

  try {
    const updates = { role }
    if (role !== 'business') updates.supermarket_id = null
    const { data, error } = await supabaseAdmin
      .from('customer_profiles')
      .update(updates)
      .eq('user_id', userId)
      .select('user_id, username, email, role, created_at')
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: 'No se encontró la cuenta seleccionada.' })
    return res.json(data)
  } catch (error) {
    console.error('Registered customer account role update failed', error)
    return res.status(503).json({ error: 'No se pudo actualizar el tipo de cuenta. Verifica que la migración de roles esté aplicada.' })
  }
})

app.delete('/admin/customer-accounts/:userId', requireAdmin, async (req, res) => {
  const userId = String(req.params.userId || '')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return res.status(400).json({ error: 'La cuenta seleccionada no es válida.' })
  }
  if (!supabaseAdmin) {
    return res.status(503).json({ error: 'La administración de cuentas requiere SUPABASE_SERVICE_ROLE_KEY en el backend.' })
  }

  try {
    const { data: account, error: accountError } = await supabaseAdmin
      .from('customer_profiles')
      .select('user_id, username, role')
      .eq('user_id', userId)
      .maybeSingle()
    if (accountError) throw accountError
    if (!account) return res.status(404).json({ error: 'No se encontró la cuenta seleccionada.' })
    if (String(account.username).toLowerCase() === String(req.admin || '').toLowerCase()) {
      return res.status(403).json({ error: 'No puedes eliminar la cuenta de administrador que estás utilizando.' })
    }

    if (account.role === 'administrator') {
      const { count, error: countError } = await supabaseAdmin
        .from('customer_profiles')
        .select('user_id', { count: 'exact', head: true })
        .eq('role', 'administrator')
      if (countError) throw countError
      if (count <= 1) {
        return res.status(409).json({ error: 'No se puede eliminar la última cuenta administradora.' })
      }
    }

    const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(userId, false)
    if (deleteError) throw deleteError
    return res.status(204).end()
  } catch (error) {
    console.error('Registered customer account deletion failed', error)
    return res.status(503).json({ error: 'No se pudo eliminar la cuenta y sus datos asociados.' })
  }
})

app.put('/admin/business-accounts/:userId', requireAdmin, async (req, res) => {
  const userId = String(req.params.userId || '')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return res.status(400).json({ error: 'La cuenta seleccionada no es válida.' })
  }

  const role = String(req.body?.role || '')
  const supermarketId = req.body?.supermarketId ? String(req.body.supermarketId) : null
  if (!['customer', 'business'].includes(role)) {
    return res.status(400).json({ error: 'El tipo de cuenta no es válido.' })
  }
  if (role === 'customer' && supermarketId) {
    return res.status(400).json({ error: 'Las cuentas de cliente no pueden tener un supermercado asignado.' })
  }
  if (supermarketId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(supermarketId)) {
    return res.status(400).json({ error: 'El supermercado seleccionado no es válido.' })
  }

  try {
    if (supermarketId) {
      const { data: store, error: storeError } = await analysisWriter
        .from('supermarkets')
        .select('id')
        .eq('id', supermarketId)
        .maybeSingle()
      if (storeError) throw storeError
      if (!store) return res.status(400).json({ error: 'El supermercado seleccionado no existe.' })
    }

    const { data, error } = await analysisWriter
      .from('customer_profiles')
      .update({ role, supermarket_id: role === 'business' ? supermarketId : null })
      .eq('user_id', userId)
      .select('user_id, username, email, role, supermarket_id')
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: 'No se encontró la cuenta seleccionada.' })
    return res.json(data)
  } catch (error) {
    console.error('Business account assignment failed', error)
    return res.status(503).json({ error: 'No se pudo actualizar la cuenta comercial.' })
  }
})

app.get('/business/catalog', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, requireBusinessStore, async (req, res) => {
  const search = String(req.query.search || '').trim()
  const requestedPage = Number(req.query.page || 1)
  if (search.length > 120) return res.status(400).json({ error: 'La búsqueda no puede superar 120 caracteres.' })
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
    return res.status(400).json({ error: 'La página solicitada no es válida.' })
  }

  const page = Math.min(requestedPage, 1000000)
  const pageSize = 40
  const offset = (page - 1) * pageSize

  try {
    let pageProducts
    let offersByProduct = new Map()
    let hasMore

    if (search) {
      const searchTerms = search.split(/\s+/).filter(Boolean)
      let productsQuery = analysisWriter
        .from('products')
        .select('id, name, image')
        .order('name', { ascending: true })
        .order('id', { ascending: true })
      searchTerms.forEach((term) => {
        productsQuery = productsQuery.ilike('name', `%${term}%`)
      })
      const { data: productRows, error: productsError } = await productsQuery.range(offset, offset + pageSize)
      if (productsError) throw productsError

      hasMore = (productRows || []).length > pageSize
      pageProducts = (productRows || []).slice(0, pageSize)
      const productIds = pageProducts.map((product) => product.id)
      if (productIds.length) {
        const { data: offers, error: offersError } = await analysisWriter
          .from('offers')
          .select('id, product_id, cash_price')
          .eq('supermarket', req.businessStore.name)
          .in('product_id', productIds)
        if (offersError) throw offersError
        offersByProduct = new Map((offers || []).map((offer) => [String(offer.product_id), offer]))
      }
    } else {
      const { data: offerRows, error: offersError } = await analysisWriter
        .from('offers')
        .select('id, product_id, cash_price')
        .eq('supermarket', req.businessStore.name)
        .order('product_id', { ascending: true })
        .range(offset, offset + pageSize)
      if (offersError) throw offersError

      hasMore = (offerRows || []).length > pageSize
      const pageOffers = (offerRows || []).slice(0, pageSize)
      const productIds = pageOffers.map((offer) => offer.product_id)
      offersByProduct = new Map(pageOffers.map((offer) => [String(offer.product_id), offer]))

      if (productIds.length) {
        const { data: productRows, error: productsError } = await analysisWriter
          .from('products')
          .select('id, name, image')
          .in('id', productIds)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
        if (productsError) throw productsError
        pageProducts = productRows || []
      } else {
        pageProducts = []
      }
    }

    return res.json({
      store: req.businessStore,
      page,
      hasMore,
      products: pageProducts.map((product) => {
        const offer = offersByProduct.get(String(product.id))
        return {
          ...product,
          available: Boolean(offer),
          offerId: offer?.id || null,
          cashPrice: Number(offer?.cash_price) || null,
        }
      }),
    })
  } catch (error) {
    console.error('Business catalog listing failed', error)
    return res.status(503).json({ error: 'No se pudo cargar el catálogo comercial.' })
  }
})

app.get('/business/price-history', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, requireBusinessStore, async (req, res) => {
  try {
    const { data: historyRows, error } = await analysisWriter
      .from('price_history')
      .select('id, product_id, offer_id, observed_at, cash_price, source, product:products(name), offer:offers!inner(supermarket)')
      .eq('offer.supermarket', req.businessStore.name)
      .order('observed_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(500)
    if (error) throw error

    const rowsByOffer = new Map()
    for (const row of historyRows || []) {
      if (row.offer_id === null) continue
      const offerId = String(row.offer_id)
      const offerRows = rowsByOffer.get(offerId) || []
      offerRows.push(row)
      rowsByOffer.set(offerId, offerRows)
    }

    const history = [...rowsByOffer.values()]
      .flatMap((offerRows) => {
        const chronologicalRows = [...offerRows].reverse()
        return chronologicalRows.map((row, index) => ({
          id: row.id,
          productName: row.product?.name || 'Producto',
          previousPrice: index > 0 ? Number(chronologicalRows[index - 1].cash_price) : null,
          cashPrice: Number(row.cash_price),
          observedAt: row.observed_at,
          source: row.source,
        }))
      })
      .sort((left, right) => new Date(right.observedAt) - new Date(left.observedAt))

    return res.json({ history })
  } catch (error) {
    console.error('Business price history listing failed', error)
    return res.status(503).json({ error: 'No se pudo cargar el historial de precios.' })
  }
})

app.get('/business/disco-price-history', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  try {
    const profile = await getCustomerProfile(req.customerUser)
    if (!['business', 'administrator'].includes(profile.role)) {
      return res.status(403).json({ error: 'Esta función está disponible solo para cuentas comerciales.' })
    }

    const { data: historyRows, error } = await analysisWriter
      .from('price_history')
      .select('id, product_id, offer_id, observed_at, cash_price, source, product:products(name), offer:offers!inner(supermarket)')
      .eq('offer.supermarket', 'Disco')
      .order('observed_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(500)
    if (error) throw error

    const rowsByOffer = new Map()
    for (const row of historyRows || []) {
      if (row.offer_id === null) continue
      const offerId = String(row.offer_id)
      const offerRows = rowsByOffer.get(offerId) || []
      offerRows.push(row)
      rowsByOffer.set(offerId, offerRows)
    }

    const history = [...rowsByOffer.values()]
      .flatMap((offerRows) => {
        const chronologicalRows = [...offerRows].reverse()
        return chronologicalRows.map((row, index) => ({
          id: row.id,
          productName: row.product?.name || 'Producto',
          previousPrice: index > 0 ? Number(chronologicalRows[index - 1].cash_price) : null,
          cashPrice: Number(row.cash_price),
          observedAt: row.observed_at,
          source: row.source,
        }))
      })
      .sort((left, right) => new Date(right.observedAt) - new Date(left.observedAt))

    return res.json({ history })
  } catch (error) {
    console.error('Disco price history listing failed', error)
    return res.status(503).json({ error: 'No se pudo cargar el historial de precios de Disco.' })
  }
})

app.put('/business/catalog/:productId', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, requireBusinessStore, requireBusinessCatalogWrite, async (req, res) => {
  const productId = Number(req.params.productId)
  const available = req.body?.available
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    return res.status(400).json({ error: 'El producto seleccionado no es válido.' })
  }
  if (typeof available !== 'boolean') {
    return res.status(400).json({ error: 'Indica si el producto debe estar disponible.' })
  }

  const cashPrice = Number(req.body?.cashPrice)
  if (available && (!Number.isFinite(cashPrice) || cashPrice <= 0)) {
    return res.status(400).json({ error: 'El precio debe ser un número mayor que cero.' })
  }

  try {
    const { data: product, error: productError } = await analysisWriter
      .from('products')
      .select('id')
      .eq('id', productId)
      .maybeSingle()
    if (productError) throw productError
    if (!product) return res.status(404).json({ error: 'No se encontró el producto del catálogo.' })

    const { data: existingOffer, error: offerLookupError } = await analysisWriter
      .from('offers')
      .select('id, cash_price')
      .eq('product_id', productId)
      .eq('supermarket', req.businessStore.name)
      .maybeSingle()
    if (offerLookupError) throw offerLookupError

    if (!available) {
      if (existingOffer) {
        const { error: deleteError } = await analysisWriter
          .from('offers')
          .delete()
          .eq('id', existingOffer.id)
          .eq('supermarket', req.businessStore.name)
        if (deleteError) throw deleteError
        invalidateCatalogPageCache()
        scheduleRelatedPriceStatusRefresh(productId)
      }
      return res.json({ productId, available: false })
    }

    let offer = existingOffer
    const priceChanged = !existingOffer || !sameMoneyValue(existingOffer.cash_price, cashPrice)
    if (existingOffer && priceChanged) {
      const { data, error } = await analysisWriter
        .from('offers')
        .update({ cash_price: cashPrice })
        .eq('id', existingOffer.id)
        .eq('supermarket', req.businessStore.name)
        .select('id, cash_price')
        .single()
      if (error) throw error
      offer = data
    } else if (!existingOffer) {
      const { data, error } = await analysisWriter
        .from('offers')
        .insert({
          product_id: productId,
          supermarket: req.businessStore.name,
          cash_price: cashPrice,
        })
        .select('id, cash_price')
        .single()
      if (error) throw error
      offer = data
    }

    if (priceChanged) {
      await recordPriceHistory({
        productId,
        offerId: offer.id,
        cashPrice,
        source: 'business_catalog',
        scheduleStatusRefresh: false,
      })
      scheduleRelatedPriceStatusRefresh(productId)
    }

    return res.json({
      productId,
      available: true,
      offerId: offer.id,
      cashPrice: Number(offer.cash_price),
    })
  } catch (error) {
    console.error('Business catalog update failed', error)
    return res.status(503).json({ error: 'No se pudo actualizar el producto del comercio.' })
  }
})

async function isSharedListMember(listId, userId) {
  const { data, error } = await analysisWriter
    .from('shared_shopping_list_members')
    .select('role')
    .eq('list_id', listId)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return data
}

async function notifySharedListActivity(listId, actorUserId, action, itemName = null, additionalRecipientIds = []) {
  const [{ data: list, error: listError }, { data: members, error: membersError }] = await Promise.all([
    analysisWriter.from('shared_shopping_lists').select('name').eq('id', listId).maybeSingle(),
    analysisWriter.from('shared_shopping_list_members').select('user_id').eq('list_id', listId),
  ])
  if (listError) throw listError
  if (membersError) throw membersError
  if (!list) return

  const recipientIds = [...new Set([
    ...(members || []).map((member) => member.user_id),
    ...additionalRecipientIds,
  ])].filter((recipientUserId) => (
    recipientUserId && String(recipientUserId) !== String(actorUserId)
  ))
  if (!recipientIds.length) return

  const { error } = await analysisWriter
    .from('shared_shopping_list_activity_notifications')
    .insert(recipientIds.map((recipientUserId) => ({
      list_id: listId,
      list_name: list.name,
      recipient_user_id: recipientUserId,
      actor_user_id: actorUserId,
      action,
      item_name: itemName,
    })))
  if (error) throw error

  if (action === 'item_added') {
    try {
      await sendSharedListItemAddedPushNotifications({
        adminClient: analysisWriter,
        actorUserId,
        itemName,
        listId,
        listName: list.name,
        recipientUserIds: recipientIds,
      })
    } catch (pushError) {
      console.error('Shared-list item-added push notification failed', { listId, pushError })
    }
  }
}

async function notifySharedListActivitySafely(listId, actorUserId, action, itemName = null, additionalRecipientIds = []) {
  try {
    await notifySharedListActivity(listId, actorUserId, action, itemName, additionalRecipientIds)
  } catch (error) {
    console.error('Shared-list activity notification creation failed', { listId, action, error })
  }
}

app.post('/shared-lists/:listId/invitations', sharedListInvitationIpRateLimit, requireCustomerAuth, sharedListInvitationRateLimit, async (req, res) => {
  const recipientUserId = String(req.body?.userId || '')
  const username = String(req.body?.username || '').trim().toLowerCase()
  const isValidRecipientUserId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recipientUserId)
  const isValidUsername = /^[a-z0-9]{2,32}$/.test(username)
  if (!isValidRecipientUserId && !isValidUsername) {
    return res.status(400).json({ error: 'Selecciona un usuario válido para invitar.' })
  }

  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })

    let recipientQuery = analysisWriter
      .from('customer_profiles')
      .select('user_id, username, role')
    if (isValidRecipientUserId) {
      recipientQuery = recipientQuery.eq('user_id', recipientUserId)
    } else {
      recipientQuery = recipientQuery.eq('username', username)
    }
    const { data: recipient, error: recipientError } = await recipientQuery.maybeSingle()
    if (recipientError) throw recipientError
    if (!['customer', 'administrator'].includes(recipient?.role)) {
      return res.status(404).json({ error: 'No se encontró un cliente con ese usuario.' })
    }
    if (recipient.user_id === req.customerUser.id) {
      return res.status(400).json({ error: 'No puedes invitarte a tu propia lista.' })
    }

    const recipientMembership = await isSharedListMember(req.params.listId, recipient.user_id)
    if (recipientMembership) return res.status(409).json({ error: 'Ese usuario ya participa en la lista.' })

    const { data: list, error: listError } = await analysisWriter
      .from('shared_shopping_lists')
      .select('name')
      .eq('id', req.params.listId)
      .maybeSingle()
    if (listError) throw listError
    if (!list) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })

    const { data: invitation, error: invitationError } = await analysisWriter
      .from('shared_shopping_list_invitations')
      .insert({
        list_id: req.params.listId,
        inviter_user_id: req.customerUser.id,
        invitee_user_id: recipient.user_id,
      })
      .select('id')
      .single()
    if (invitationError?.code === '23505') {
      return res.status(409).json({ error: 'Ya le enviaste una invitación a esa persona.' })
    }
    if (invitationError) throw invitationError
    try {
      await sendSharedListInvitationPushNotification({
        adminClient: analysisWriter,
        actorUserId: req.customerUser.id,
        invitationId: invitation.id,
        inviteeUserId: recipient.user_id,
        listId: req.params.listId,
        listName: list.name,
      })
    } catch (pushError) {
      console.error('Shared-list invitation push notification failed', {
        invitationId: invitation.id,
        listId: req.params.listId,
        pushError,
      })
    }
    return res.status(201).json({ id: invitation.id, username: recipient.username })
  } catch (error) {
    console.error('Shared-list invitation creation failed', error)
    return res.status(503).json({ error: 'No se pudo enviar la invitación.' })
  }
})

app.get('/shared-lists', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  try {
    const { data: memberships, error: membershipError } = await analysisWriter
      .from('shared_shopping_list_members')
      .select('list_id, role, joined_at')
      .eq('user_id', req.customerUser.id)
      .order('joined_at', { ascending: false })
    if (membershipError) throw membershipError

    const listIds = (memberships || []).map((membership) => membership.list_id)
    if (!listIds.length) return res.json([])

    const { data: lists, error: listsError } = await analysisWriter
      .from('shared_shopping_lists')
      .select('id, name, owner_user_id, created_at, updated_at')
      .in('id', listIds)
      .order('updated_at', { ascending: false })
    if (listsError) throw listsError

    const roleByListId = new Map(memberships.map((membership) => [membership.list_id, membership.role]))
    return res.json((lists || []).map((list) => ({
      ...list,
      role: roleByListId.get(list.id) || 'member',
    })))
  } catch (error) {
    console.error('Shared-list fetch failed', error)
    return res.status(503).json({ error: 'No se pudieron cargar las listas. Verifica que la migración de listas compartidas esté aplicada en Supabase.' })
  }
})

app.post('/shared-lists', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const name = String(req.body?.name || '').trim()
  if (!name || name.length > 80) {
    return res.status(400).json({ error: 'El nombre debe tener entre 1 y 80 caracteres.' })
  }
  try {
    const { data: list, error: listError } = await analysisWriter
      .from('shared_shopping_lists')
      .insert({
        name,
        owner_user_id: req.customerUser.id,
        invite_code: crypto.randomBytes(24).toString('base64url'),
      })
      .select('id, name, owner_user_id, invite_code, created_at, updated_at')
      .single()
    if (listError) throw listError

    const { error: membershipError } = await analysisWriter
      .from('shared_shopping_list_members')
      .insert({ list_id: list.id, user_id: req.customerUser.id, role: 'owner' })
    if (membershipError) {
      const { error: cleanupError } = await analysisWriter
        .from('shared_shopping_lists')
        .delete()
        .eq('id', list.id)
      if (cleanupError) console.error('Failed to clean up incomplete shared list', cleanupError)
      throw membershipError
    }

    return res.status(201).json(list)
  } catch (error) {
    console.error('Shared-list creation failed', error)
    return res.status(503).json({ error: 'No se pudo crear la lista. Verifica que la migración de listas compartidas esté aplicada en Supabase.' })
  }
})

app.post('/shared-lists/join', sharedListJoinIpRateLimit, requireCustomerAuth, sharedListJoinRateLimit, async (req, res) => {
  const inviteCode = String(req.body?.inviteCode || '').trim()
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(inviteCode)) {
    return res.status(400).json({ error: 'El enlace o código de invitación no es válido.' })
  }

  try {
    const { data: list, error: listError } = await analysisWriter
      .from('shared_shopping_lists')
      .select('id, name, owner_user_id, created_at, updated_at')
      .eq('invite_code', inviteCode)
      .maybeSingle()
    if (listError) throw listError
    if (!list) return res.status(404).json({ error: 'No se encontró una lista con esa invitación.' })

    const existingMembership = await isSharedListMember(list.id, req.customerUser.id)
    const { error: membershipError } = await analysisWriter
      .from('shared_shopping_list_members')
      .upsert(
        { list_id: list.id, user_id: req.customerUser.id, role: 'member' },
        { onConflict: 'list_id,user_id', ignoreDuplicates: true },
      )
    if (membershipError) throw membershipError
    if (!existingMembership) {
      await notifySharedListActivitySafely(list.id, req.customerUser.id, 'member_joined')
    }
    return res.json(list)
  } catch (error) {
    console.error('Joining shared list failed', error)
    return res.status(503).json({ error: 'No se pudo aceptar la invitación. Inténtalo nuevamente.' })
  }
})

app.delete('/shared-lists/:listId', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })
    if (membership.role !== 'owner') {
      return res.status(403).json({ error: 'Solo quien creó la lista puede eliminarla.' })
    }

    const { error, count } = await analysisWriter
      .from('shared_shopping_lists')
      .delete({ count: 'exact' })
      .eq('id', req.params.listId)
      .eq('owner_user_id', req.customerUser.id)
    if (error) throw error
    if (!count) return res.status(404).json({ error: 'No se encontró la lista.' })
    return res.status(204).end()
  } catch (error) {
    console.error('Shared-list deletion failed', error)
    return res.status(503).json({ error: 'No se pudo eliminar la lista.' })
  }
})

app.delete('/shared-lists/:listId/members/:userId', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const targetUserId = String(req.params.userId || '')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
    return res.status(400).json({ error: 'El usuario seleccionado no es válido.' })
  }
  if (targetUserId === req.customerUser.id) {
    return res.status(400).json({ error: 'Usa la opción de abandonar la lista para salir.' })
  }

  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })
    if (membership.role !== 'owner') {
      return res.status(403).json({ error: 'Solo el creador puede quitar participantes.' })
    }

    const { data: targetMembership, error: targetError } = await analysisWriter
      .from('shared_shopping_list_members')
      .select('role')
      .eq('list_id', req.params.listId)
      .eq('user_id', targetUserId)
      .maybeSingle()
    if (targetError) throw targetError
    if (!targetMembership) return res.status(404).json({ error: 'Ese usuario ya no participa en la lista.' })
    if (targetMembership.role === 'owner') {
      return res.status(400).json({ error: 'El creador debe abandonar la lista para transferir la propiedad.' })
    }

    const { error } = await analysisWriter
      .from('shared_shopping_list_members')
      .delete()
      .eq('list_id', req.params.listId)
      .eq('user_id', targetUserId)
      .eq('role', 'member')
    if (error) throw error
    await notifySharedListActivitySafely(req.params.listId, req.customerUser.id, 'member_removed', null, [targetUserId])
    return res.status(204).end()
  } catch (error) {
    console.error('Shared-list member removal failed', error)
    return res.status(503).json({ error: 'No se pudo quitar al participante de la lista.' })
  }
})

app.post('/shared-lists/:listId/leave', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })

    const { data, error } = await analysisWriter.rpc('leave_shared_shopping_list', {
      list_id_input: req.params.listId,
      leaving_user_id_input: req.customerUser.id,
    })
    if (error) throw error
    const result = Array.isArray(data) ? data[0] : data
    if (!result) throw new Error('Shared-list leave operation returned no result')
    if (!result.list_deleted) {
      await notifySharedListActivitySafely(req.params.listId, req.customerUser.id, 'member_left', null, [req.customerUser.id])
    }
    return res.json({
      listDeleted: result.list_deleted,
      transferredToUserId: result.transferred_to_user_id,
    })
  } catch (error) {
    console.error('Leaving shared list failed', error)
    return res.status(503).json({ error: 'No se pudo abandonar la lista. Verifica que la migración de administración de participantes esté aplicada.' })
  }
})

app.get('/shared-lists/:listId', customerIpReadRateLimit, requireCustomerAuth, customerReadRateLimit, async (req, res) => {
  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })

    const [{ data: list, error: listError }, { data: items, error: itemsError }, { data: members, error: membersError }] = await Promise.all([
      analysisWriter
        .from('shared_shopping_lists')
        .select('id, name, owner_user_id, invite_code, created_at, updated_at')
        .eq('id', req.params.listId)
        .maybeSingle(),
      analysisWriter
        .from('shared_shopping_list_items')
        .select('id, product_id, item_name, quantity, is_checked, added_by, created_at')
        .eq('list_id', req.params.listId)
        .order('created_at', { ascending: true }),
      analysisWriter
        .from('shared_shopping_list_members')
        .select('user_id, role, joined_at')
        .eq('list_id', req.params.listId)
        .order('joined_at', { ascending: true }),
    ])
    if (listError) throw listError
    if (itemsError) throw itemsError
    if (membersError) throw membersError
    if (!list) return res.status(404).json({ error: 'No se encontró la lista.' })

    const profileUserIds = [...new Set([
      ...(members || []).map((member) => member.user_id),
      ...(items || []).map((item) => item.added_by).filter(Boolean),
    ])]
    const productIds = [...new Set((items || [])
      .map((item) => item.product_id)
      .filter((productId) => productId !== null && productId !== undefined)
      .map(String))]
    const productNames = [...new Map((items || [])
      .filter((item) => item.product_id === null || item.product_id === undefined)
      .map((item) => item.item_name.trim())
      .filter(Boolean)
      .map((name) => [normalizeProductName(name), name])).values()]
    const productSelect = 'id, name, image, source, offers(supermarket, cash_price)'
    const [profilesResult, productsByIdResult, productsByNameResults] = await Promise.all([
      profileUserIds.length
        ? analysisWriter
          .from('customer_profiles')
          .select('user_id, username')
          .in('user_id', profileUserIds)
        : Promise.resolve({ data: [], error: null }),
      productIds.length
        ? analysisWriter.from('products').select(productSelect).in('id', productIds)
        : Promise.resolve({ data: [], error: null }),
      Promise.all(productNames.map((name) => {
        const searchName = name.replace(/[%_*]/g, '').trim()
        return searchName
          ? analysisWriter
            .from('products')
            .select(productSelect)
            .ilike('name', `%${searchName}%`)
            .limit(20)
          : Promise.resolve({ data: [], error: null })
      })),
    ])
    const { data: profiles, error: profilesError } = profilesResult
    if (profilesError) throw profilesError
    const usernameByUserId = new Map((profiles || []).map((profile) => [profile.user_id, profile.username]))
    if (productsByIdResult.error) throw productsByIdResult.error
    productsByNameResults.forEach((result) => {
      if (result.error) throw result.error
    })
    const products = [...new Map(
      [...(productsByIdResult.data || []), ...productsByNameResults.flatMap((result) => result.data || [])]
        .map((product) => [String(product.id), product]),
    ).values()]

    const supermarketNames = [...new Set((products || [])
      .flatMap((product) => (product.offers || []).map((offer) => offer.supermarket))
      .filter(Boolean))]
    const { data: supermarkets, error: supermarketsError } = supermarketNames.length
      ? await analysisWriter.from('supermarkets').select('name, image').in('name', supermarketNames)
      : { data: [], error: null }
    if (supermarketsError) throw supermarketsError

    const supermarketImages = new Map((supermarkets || []).map((supermarket) => [supermarket.name, supermarket.image]))
    const productDetails = (products || []).map((product) => {
      const offers = (product.offers || [])
        .map((offer) => ({
          supermarket: offer.supermarket,
          price: normalizeDiscoStoredPrice(offer.cash_price, product.source),
        }))
        .filter((offer) => Number.isFinite(offer.price) && offer.price > 0)
        .sort((left, right) => left.price - right.price)
      const lowestOffer = offers[0]
      return {
        id: product.id,
        name: product.name,
        image: product.image,
        currentPrice: lowestOffer?.price ?? null,
        supermarket: lowestOffer?.supermarket || null,
        supermarketImage: lowestOffer ? supermarketImages.get(lowestOffer.supermarket) || null : null,
      }
    })
    const productById = new Map(productDetails.map((product) => [String(product.id), product]))
    const productsByNormalizedName = new Map()
    for (const product of productDetails) {
      const key = normalizeProductName(product.name)
      const matches = productsByNormalizedName.get(key) || []
      matches.push(product)
      productsByNormalizedName.set(key, matches)
    }
    const findProductByName = (name) => {
      const normalizedName = normalizeProductName(name)
      const exactMatches = productsByNormalizedName.get(normalizedName) || []
      if (exactMatches.length === 1) return exactMatches[0]
      return null
    }

    return res.json({
      ...list,
      role: membership.role,
      memberCount: members?.length || 1,
      members: (members || []).map((member) => ({
        user_id: member.user_id,
        username: usernameByUserId.get(member.user_id) || 'Usuario',
        role: member.role,
        joined_at: member.joined_at,
      })),
      items: (items || []).map((item) => ({
        ...item,
        added_by_username: usernameByUserId.get(item.added_by) || null,
        product: item.product_id
          ? productById.get(String(item.product_id))
            || findProductByName(item.item_name)
          : findProductByName(item.item_name),
      })),
    })
  } catch (error) {
    console.error('Shared-list detail fetch failed', error)
    return res.status(503).json({ error: 'No se pudo cargar la lista compartida.' })
  }
})

app.post('/shared-lists/:listId/items', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const itemName = String(req.body?.itemName || '').trim()
  const quantity = Number(req.body?.quantity ?? 1)
  const productId = req.body?.productId === undefined || req.body?.productId === null
    ? null
    : String(req.body.productId).trim()
  const isValidProductId = productId === null
    || (/^[1-9]\d{0,18}$/.test(productId) && BigInt(productId) <= 9223372036854775807n)
  if (!isValidProductId) {
    return res.status(400).json({ error: 'El producto seleccionado no es válido.' })
  }
  if (!itemName || itemName.length > 160 || !Number.isFinite(quantity) || quantity <= 0 || quantity > 999) {
    return res.status(400).json({ error: 'Ingresa un artículo y una cantidad válida (máximo 999).' })
  }

  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })
    const { data, error } = await analysisWriter
      .from('shared_shopping_list_items')
      .insert({
        list_id: req.params.listId,
        product_id: productId,
        item_name: itemName,
        quantity,
        added_by: req.customerUser.id,
      })
      .select('id, product_id, item_name, quantity, is_checked, added_by, created_at')
      .single()
    if (error) throw error
    await notifySharedListActivitySafely(req.params.listId, req.customerUser.id, 'item_added', data.item_name)
    return res.status(201).json(data)
  } catch (error) {
    console.error('Shared-list item creation failed', error)
    return res.status(503).json({ error: 'No se pudo agregar el artículo a la lista.' })
  }
})

app.patch('/shared-lists/:listId/items/:itemId', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  const changes = {}
  if (typeof req.body?.isChecked === 'boolean') changes.is_checked = req.body.isChecked
  if (req.body?.quantity !== undefined) {
    const quantity = Number(req.body.quantity)
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 999) {
      return res.status(400).json({ error: 'La cantidad debe ser mayor que 0 y no superar 999.' })
    }
    changes.quantity = quantity
  }
  if (typeof req.body?.itemName === 'string') {
    const itemName = req.body.itemName.trim()
    if (!itemName || itemName.length > 160) {
      return res.status(400).json({ error: 'El nombre del artículo debe tener entre 1 y 160 caracteres.' })
    }
    changes.item_name = itemName
  }
  if (!Object.keys(changes).length) return res.status(400).json({ error: 'No hay cambios válidos para guardar.' })

  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })
    const { data, error } = await analysisWriter
      .from('shared_shopping_list_items')
      .update(changes)
      .eq('id', req.params.itemId)
      .eq('list_id', req.params.listId)
      .select('id, product_id, item_name, quantity, is_checked, added_by, created_at')
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: 'No se encontró el artículo.' })
    await notifySharedListActivitySafely(req.params.listId, req.customerUser.id, 'item_updated', data.item_name)
    return res.json(data)
  } catch (error) {
    console.error('Shared-list item update failed', error)
    return res.status(503).json({ error: 'No se pudo actualizar el artículo.' })
  }
})

app.delete('/shared-lists/:listId/items/:itemId', customerIpWriteRateLimit, requireCustomerAuth, customerWriteRateLimit, async (req, res) => {
  try {
    const membership = await isSharedListMember(req.params.listId, req.customerUser.id)
    if (!membership) return res.status(404).json({ error: 'No se encontró la lista o no tienes acceso.' })
    const { data: item, error } = await analysisWriter
      .from('shared_shopping_list_items')
      .delete({ count: 'exact' })
      .eq('id', req.params.itemId)
      .eq('list_id', req.params.listId)
      .select('item_name')
      .maybeSingle()
    if (error) throw error
    if (!item) return res.status(404).json({ error: 'No se encontró el artículo.' })
    void notifySharedListActivitySafely(req.params.listId, req.customerUser.id, 'item_removed', item.item_name)
    return res.status(204).end()
  } catch (error) {
    console.error('Shared-list item deletion failed', error)
    return res.status(503).json({ error: 'No se pudo quitar el artículo.' })
  }
})

// Admin: update offers prices by category with a percentage
app.post('/admin/update-prices', requireAdmin, async (req, res) => {
  try {
    const { categoryId, brandId, supermarket, percentage, updatedAt } = req.body || {}
    if (isCatalogWriteBlocked(supermarket)) {
      return res.status(503).json({
        code: 'catalog_maintenance',
        error: `Las escrituras de ${supermarket} están pausadas temporalmente por mantenimiento de catálogo.`,
        blockedSupermarkets: [supermarket],
      })
    }
    if ((!categoryId && !brandId && !supermarket) || typeof percentage !== 'number') {
      return res.status(400).json({ error: 'categoryId, brandId or supermarket and numeric percentage required' })
    }
    if (percentage === 0) return res.json({ updated: 0 })
    let operationDate
    if (updatedAt) {
      operationDate = new Date(`${updatedAt}T12:00:00`)
      if (Number.isNaN(operationDate.getTime())) return res.status(400).json({ error: 'Invalid update date' })
    }

    // fetch products with offers and filter locally by multiple possible category fields
    const { data: allProducts, error: allErr } = await analysisWriter.from('products').select('*, offers(*)')
    if (allErr) {
      console.error('Error fetching products', allErr)
      return res.status(500).json({ error: 'Error fetching products' })
    }

    const products = (allProducts || []).filter((p) => {
      if (categoryId) {
        const catCandidates = []
        if (p.category_id) catCandidates.push(p.category_id)
        if (p.category) catCandidates.push(p.category)
        if (p['category.id']) catCandidates.push(p['category.id'])
        if (p['category.name']) catCandidates.push(p['category.name'])
        if (p.categories && p.categories.name) catCandidates.push(p.categories.name)
        if (!catCandidates.some((c) => c && String(c) === String(categoryId))) return false
      }
      if (brandId) {
        const brandCandidates = []
        if (p.brand_id) brandCandidates.push(p.brand_id)
        if (p.brand) brandCandidates.push(p.brand)
        if (p['brand.id']) brandCandidates.push(p['brand.id'])
        if (p['brand.name']) brandCandidates.push(p['brand.name'])
        if (p.brands && p.brands.name) brandCandidates.push(p.brands.name)
        if (!brandCandidates.some((b) => b && String(b) === String(brandId))) return false
      }
      return true
    })

    const productIds = products.map((p) => p.id).filter(Boolean)
    if (!productIds.length) {
      return res.json({ updated: 0 })
    }

    // fetch offers for these products
    const { data: allOffers, error: offersErr } = await analysisWriter.from('offers').select('*').in('product_id', productIds)
    if (offersErr) {
      console.error('Error fetching offers', offersErr)
      return res.status(500).json({ error: 'Error fetching offers' })
    }
    const offers = (allOffers || []).filter((offer) => (
      (!supermarket || offer.supermarket === supermarket)
      && !isCatalogWriteBlocked(offer.supermarket)
    ))
    if (!offers.length) return res.json({ updated: 0 })

    // update each offer individually with the new price
    let updatedCount = 0
    const changes = []
    for (const offer of offers || []) {
      if (isCatalogWriteBlocked(offer.supermarket)) continue
      const current = Number(offer.cash_price || 0)
      const newPrice = Math.round(current * (1 + percentage / 100))
      const { error: upErr } = await analysisWriter.from('offers').update({ cash_price: newPrice }).eq('id', offer.id)
      if (upErr) {
        console.error('Error updating offer', offer.id, upErr)
        const capacityError = createPriceStatusQueueErrorPayload(upErr, { rolledBack: null })
        if (capacityError) {
          return res.status(503).json({
            ...capacityError,
            partialWriteState: 'unknown',
            updated: updatedCount,
          })
        }
      }
      else {
        updatedCount++
        changes.push({
          offerId: offer.id,
          productId: offer.product_id,
          previousCashPrice: current,
          updatedCashPrice: newPrice,
        })
        await recordPriceHistory({
          productId: offer.product_id,
          offerId: offer.id,
          cashPrice: newPrice,
          source: 'bulk_admin',
        })
      }
    }

    const { error: logError } = await analysisWriter.from('price_update_log').insert({
      admin_username: req.admin,
      ...(operationDate ? { updated_at: operationDate.toISOString() } : {}),
      filters: { categoryId: categoryId || null, brandId: brandId || null, supermarket: supermarket || null },
      percentage,
      products_updated: new Set(changes.map((change) => String(change.productId))).size,
      changes,
    })
    if (logError) {
      console.error('Error recording price update', logError)
      const capacityError = createPriceStatusQueueErrorPayload(logError, { rolledBack: null })
      if (capacityError) {
        return res.status(503).json({
          ...capacityError,
          partialWriteState: 'unknown',
          updated: updatedCount,
        })
      }
      return res.status(500).json({ error: 'Prices updated, but the operation could not be recorded' })
    }

    for (const productId of new Set(changes.map((change) => String(change.productId)))) {
      scheduleRelatedPriceStatusRefresh(productId)
    }
    res.json({ updated: updatedCount })
  } catch (e) {
    console.error(e)
    const capacityError = createPriceStatusQueueErrorPayload(e, { rolledBack: null })
    if (capacityError) return res.status(503).json(capacityError)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const desiredPort = process.env.PORT ? Number(process.env.PORT) : 3000
const candidatePorts = [desiredPort, 3100, 3140, 3200, 3210, 3300, 3500, 4000].filter((port, index, array) => Number.isInteger(port) && port > 0 && array.indexOf(port) === index)
let discoSyncRunning = false
const discoSyncIntervalMs = Number(process.env.DISCO_SYNC_INTERVAL_MS || 24 * 60 * 60 * 1000)
let carrefourSyncRunning = false
const carrefourSyncIntervalMs = Number(process.env.CARREFOUR_SYNC_INTERVAL_MS || 24 * 60 * 60 * 1000)
const carrefourSyncMaxOffersPerRun = Number(
  process.env.CARREFOUR_SYNC_MAX_OFFERS_PER_RUN || DEFAULT_MAX_OFFERS_PER_RUN,
)
if (!Number.isInteger(carrefourSyncIntervalMs) || carrefourSyncIntervalMs < 60 * 1000) {
  throw new TypeError('CARREFOUR_SYNC_INTERVAL_MS debe ser un entero de al menos 60000 ms')
}
if (!Number.isInteger(carrefourSyncMaxOffersPerRun)
  || carrefourSyncMaxOffersPerRun < 1
  || carrefourSyncMaxOffersPerRun > MAX_OFFERS_PER_RUN) {
  throw new TypeError(`CARREFOUR_SYNC_MAX_OFFERS_PER_RUN debe ser un entero entre 1 y ${MAX_OFFERS_PER_RUN}`)
}
app.get('/health', (_req, res) => res.json({ status: 'ok' }))
app.post('/translate/products', productTranslationIpRateLimit, async (req, res) => {
  const names = req.body?.names
  if (!Array.isArray(names) || names.length < 1 || names.length > 50) {
    return res.status(400).json({ error: 'Send between 1 and 50 product names.' })
  }

  const normalizedNames = names.map((name) => typeof name === 'string' ? name.trim() : '')
  if (normalizedNames.some((name) => !name || name.length > 200)) {
    return res.status(400).json({ error: 'Product names must contain between 1 and 200 characters.' })
  }

  try {
    const translations = await productTranslationService.translate(normalizedNames)
    return res.json({
      translations: [...translations].map(([original, translated]) => ({ original, translated })),
    })
  } catch (error) {
    if (error.code === 'TRANSLATION_SERVICE_NOT_CONFIGURED') {
      return res.status(503).json({ error: 'Product translation is not configured on the server.' })
    }
    console.error('Product translation request failed:', error.message)
    return res.status(502).json({ error: 'The product translation service could not translate the requested names.' })
  }
})

if (process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.PRICE_STATUS_BOOTSTRAP_ENABLED !== 'false') {
  const checkAnalysisDetails = process.env.PRICE_STATUS_BOOTSTRAP_CHECK_DETAILS === 'true'
  if (!checkAnalysisDetails) {
    console.info('Skipped analysis_details validation during price status bootstrap (PRICE_STATUS_BOOTSTRAP_CHECK_DETAILS=false)')
  }
  const bootstrap = priceStatusBootstrapScope === 'pending-scale-artifacts'
    ? enqueuePendingPriceScaleArtifactStatuses
    : enqueueIncompletePriceStatuses
  bootstrap(analysisWriter, priceStatusQueue, undefined, {
    checkDetails: checkAnalysisDetails,
  })
    .then((queued) => {
      if (priceStatusBootstrapScope === 'pending-scale-artifacts') {
        console.info(`Queued ${queued} pending price scale artifact products for status refresh`)
      }
    })
    .catch((error) => console.error('Unable to queue missing or stale current price statuses', error))
} else if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.info('Skipped initial price status refresh bootstrap (PRICE_STATUS_BOOTSTRAP_ENABLED=false)')
}

if (process.env.DISCO_SYNC_ENABLED === 'true' && supabaseAdmin && !isCatalogWriteBlocked('Disco')) {
  setInterval(async () => {
    if (discoSyncRunning) return
    discoSyncRunning = true
    try {
      const result = await syncDiscoPrices({
        database: supabaseAdmin,
        onCatalogChange: invalidateCatalogPageCache,
      })
      console.log(`Disco scheduled sync: ${result.updated.length} updated, ${result.unchanged.length} unchanged, ${result.unavailable.length} unavailable, ${result.suspicious.length} suspicious`)
    } catch (error) {
      console.error('Disco scheduled sync failed:', error.message)
    } finally {
      discoSyncRunning = false
    }
  }, discoSyncIntervalMs)
  console.log(`Disco scheduled sync enabled every ${discoSyncIntervalMs}ms`)
} else if (process.env.DISCO_SYNC_ENABLED === 'true' && !supabaseAdmin) {
  console.error('Disco scheduled sync disabled: SUPABASE_SERVICE_ROLE_KEY is required for catalog price sync')
}

if (process.env.CARREFOUR_SYNC_ENABLED === 'true' && supabaseAdmin) {
  setInterval(async () => {
    if (carrefourSyncRunning) return
    carrefourSyncRunning = true
    try {
      const postalCode = normalizePostalCode(process.env.CARREFOUR_SYNC_POSTAL_CODE || '5186')
      if (!postalCode) throw new Error('CARREFOUR_SYNC_POSTAL_CODE debe ser un código postal válido')
      const result = await syncCarrefourPrices({
        database: supabaseAdmin,
        historyRecorder: recordPriceHistory,
        postalCode,
        onCatalogChange: invalidateCatalogPageCache,
        maxOffersPerRun: carrefourSyncMaxOffersPerRun,
      })
      for (const entry of result.updated) {
        if (entry.previousCashPrice !== entry.updatedCashPrice) {
          scheduleRelatedPriceStatusRefresh(entry.productId)
        }
      }
      console.log(
        `Carrefour scheduled sync (${postalCode}): ${result.updated.length} updated, `
        + `${result.unchanged.length} unchanged, ${result.unavailable.length} unavailable, `
        + `${result.suspicious.length} suspicious, ${result.identityMismatch.length} identity mismatches, `
        + `${result.needsReview.length} needing review, ${result.errors.length} errors, `
        + `batch ${result.checked}/${result.batchLimit}, cursor ${result.nextOfferId ?? 'start'}`,
      )
    } catch (error) {
      console.error('Carrefour scheduled sync failed:', error.message, error.operationId ? { operationId: error.operationId, resultUnknown: error.resultUnknown } : '')
    } finally {
      carrefourSyncRunning = false
    }
  }, carrefourSyncIntervalMs)
  console.log(`Carrefour scheduled sync enabled every ${carrefourSyncIntervalMs}ms`)
} else if (process.env.CARREFOUR_SYNC_ENABLED === 'true' && !supabaseAdmin) {
  console.error('Carrefour scheduled sync disabled: SUPABASE_SERVICE_ROLE_KEY is required for catalog price sync')
}

let server = null
function startServerAt(portIndex = 0) {
  if (portIndex >= candidatePorts.length) {
    console.error('No free port available for the admin API server')
    process.exit(1)
    return
  }

  const port = candidatePorts[portIndex]
  server = app.listen(port, () => {
    const actual = server.address().port
    console.log(`Server running on port ${actual}`)
  })

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.warn(`Port ${port} in use; trying ${candidatePorts[portIndex + 1] || 'next available'}`)
      startServerAt(portIndex + 1)
      return
    }

    console.error('Server error:', err && err.message)
  })
}

startServerAt()
