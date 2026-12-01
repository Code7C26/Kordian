import { calculateMedian } from './priceStatus.js'

const normalize = (value) => String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const BROAD_COMPARABLE_TYPES = new Set([
  'bebida',
  'cuidado capilar',
  'desinfeccion',
  'electrodomestico',
  'higiene bucal',
  'lavado de ropa',
  'medicamento',
])
const PRODUCT_NAME_STOP_WORDS = new Set([
  'a', 'al', 'con', 'de', 'del', 'el', 'en', 'la', 'las', 'lo', 'los', 'para', 'por', 'sin', 'un', 'una', 'unos', 'unas', 'y',
  'producto', 'pack', 'promo', 'promocion', 'oferta', 'contenido', 'neto', 'peso', 'sabor', 'sabores', 'tipo',
  'bebida', 'lavado', 'limpieza', 'ropa', 'hogar', 'personal', 'electrodomestico',
  'kg', 'kgs', 'kilo', 'kilos', 'g', 'gr', 'grs', 'gramo', 'gramos', 'mg', 'l', 'lt', 'lts', 'litro', 'litros', 'ml', 'cc', 'cl',
  'un', 'unidad', 'unidades', 'ud', 'uds', 'clasico', 'clasica',
])

function getProductFamilyTokens(product) {
  const brand = product.brand || product.brand_name || product.brands?.name || ''
  const brandTokens = new Set(normalize(brand).split(/[^a-z0-9]+/).filter(Boolean))
  return normalize(product.name)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2
      && !/^\d+(?:kg|kgs|kilo|kilos|g|gr|grs|gramo|gramos|mg|l|lt|lts|litro|litros|ml|cc|cl|un|unidad|unidades|ud|uds)?$/.test(token)
      && !PRODUCT_NAME_STOP_WORDS.has(token)
      && !brandTokens.has(token))
}

function hasSharedProductFamily(product, candidate) {
  const familyToken = getProductFamilyTokens(product)[0]
  return Boolean(familyToken && familyToken === getProductFamilyTokens(candidate)[0])
}

function getProductUse(product) {
  const name = normalize(product.name)
  if (/\b(lavavajillas?|vajilla|lavaplatos|platos)\b/.test(name)) return 'dish'
  if (/\b(ropa|lavarropas?)\b/.test(name)) return 'laundry'
  return null
}

function getSubcategoryUse(product) {
  const subcategory = normalize(getCatalogValue(product, 'subcategory'))
  if (/\b(cocina|vajilla|platos)\b/.test(subcategory)) return 'dish'
  if (/\b(ropa|lavado)\b/.test(subcategory)) return 'laundry'
  return null
}

function hasCompatibleProductUse(product, candidate) {
  const productUse = getProductUse(product)
  const candidateUse = getProductUse(candidate)
  if (productUse && candidateUse) return productUse === candidateUse
  if (productUse) return getSubcategoryUse(candidate) === productUse
  if (candidateUse) return getSubcategoryUse(product) === candidateUse
  return true
}

function hasCompatibleComparableType(product, candidate, classification, candidateClassification) {
  const type = normalize(classification?.type)
  const candidateType = normalize(candidateClassification?.type)
  if (type && candidateType && type !== candidateType) return false
  if (!hasCompatibleProductUse(product, candidate)) return false

  const requiresFamilyEvidence = !type || !candidateType
    || BROAD_COMPARABLE_TYPES.has(type)
    || BROAD_COMPARABLE_TYPES.has(candidateType)
  return !requiresFamilyEvidence || hasSharedProductFamily(product, candidate)
}

const getCatalogValue = (product, field) => product[field]
  || product[`${field}_name`]
  || product[`${field}s`]?.name
  || product[field === 'subcategory' ? 'subcategories' : 'categories']?.name
  || null

const getCatalogId = (product, field) => product[`${field}_id`]
  || product[`${field}Id`]
  || product[field === 'subcategory' ? 'subcategories' : 'categories']?.id
  || null

const catalogGroupKey = (product, classification) => {
  const categoryId = getCatalogId(product, 'category')
  const subcategoryId = getCatalogId(product, 'subcategory')
  if (categoryId && subcategoryId) return JSON.stringify(['ids', String(categoryId), String(subcategoryId)])

  const category = getCatalogValue(product, 'category')
  const subcategory = getCatalogValue(product, 'subcategory')
  if (category && subcategory) return JSON.stringify(['names', normalize(category), normalize(subcategory)])

  if (classification?.categoryId && classification?.subcategoryId) {
    return JSON.stringify(['classification', classification.categoryId, classification.subcategoryId])
  }
  return null
}

export function createComparableProductIndex(products = [], classificationById = new Map()) {
  const byCatalogGroup = new Map()
  const byComparableGroup = new Map()

  for (const product of products) {
    const key = catalogGroupKey(product, classificationById.get(String(product.id)))
    if (key) {
      const matches = byCatalogGroup.get(key) || []
      matches.push(product)
      byCatalogGroup.set(key, matches)
    }

    const comparableGroupId = product.comparable_group_id || product.comparableGroupId
    if (comparableGroupId) {
      const matches = byComparableGroup.get(String(comparableGroupId)) || []
      matches.push(product)
      byComparableGroup.set(String(comparableGroupId), matches)
    }
  }

  return { byCatalogGroup, byComparableGroup }
}

export function extractMeasure(product) {
  const text = [product.name, product.description, product.presentation, product.unit].join(' ')
  const matches = [...text.matchAll(/\b(\d+(?:[.,]\d+)?)\s*(kg|kgs|kilo(?:s)?|g|gr|grs|gramo(?:s)?|mg|l|lt|lts|litro(?:s)?|ml|cc|cl|unidad(?:es)?|un|u|uds?|ud)\b/gi)]
  const match = matches.at(-1)
  if (!match) return null
  const amount = Number(match[1].replace(',', '.'))
  const unit = match[2].toLowerCase()
  if (!amount) return null
  if (/^u$|^un$|^uds?$|^ud$|^unidad(?:es)?$/.test(unit)) return { amount, baseUnit: 'unit', normalizedAmount: amount }
  if (/^kg|^kilo/.test(unit)) return { amount, baseUnit: 'kg', normalizedAmount: amount }
  if (/^g|^gr|^gramo/.test(unit)) return { amount, baseUnit: 'kg', normalizedAmount: amount / 1000 }
  if (unit === 'mg') return { amount, baseUnit: 'kg', normalizedAmount: amount / 1000000 }
  if (/^l|^lt|^litro/.test(unit)) return { amount, baseUnit: 'l', normalizedAmount: amount }
  if (unit === 'ml' || unit === 'cc' || unit === 'cl') return { amount, baseUnit: 'l', normalizedAmount: amount / (unit === 'cl' ? 100 : 1000) }
  return null
}

export function normalizePrice(product, price) {
  const measure = extractMeasure(product)
  if (!measure || !price) return { price, unitPrice: null, measure }
  return { price, unitPrice: price / measure.normalizedAmount, measure }
}

export function findComparableReferences(product, products = [], classificationById = new Map(), productIndex = null) {
  const classification = classificationById.get(String(product.id))
  const groupKey = catalogGroupKey(product, classification)
  const comparableGroupId = product.comparable_group_id || product.comparableGroupId
  if (!groupKey && !comparableGroupId) {
    return { level: 'inflacion_general', references: [], referencePrice: 0, confidence: 'baja' }
  }

  const productMeasure = extractMeasure(product)
  const identityCandidates = comparableGroupId
    ? productIndex
      ? productIndex.byComparableGroup.get(String(comparableGroupId)) || []
      : products.filter((candidate) => String(
        candidate.comparable_group_id || candidate.comparableGroupId || '',
      ) === String(comparableGroupId))
    : []
  let hasIdentityGroup = identityCandidates.some((candidate) => (
    String(candidate.id) !== String(product.id)
  ))
  const peerCandidates = groupKey
    ? productIndex
      ? productIndex.byCatalogGroup.get(groupKey) || []
      : products
    : []
  const collectCandidates = (candidateProducts, identityOnly) => candidateProducts
    .filter((candidate) => String(candidate.id) !== String(product.id))
    .map((candidate) => {
      const candidateClassification = classificationById.get(String(candidate.id))
      if (identityOnly) {
        const candidateGroupId = candidate.comparable_group_id || candidate.comparableGroupId
        if (String(candidateGroupId || '') !== String(comparableGroupId)) return null
      } else if (catalogGroupKey(candidate, candidateClassification) !== groupKey) {
        return null
      }
      const sameType = normalize(candidateClassification?.type) === normalize(classification?.type)
        && Boolean(candidateClassification?.type)
      const sameVariant = classification?.variant && candidateClassification?.variant && normalize(classification.variant) === normalize(candidateClassification.variant)
      const candidateMeasure = extractMeasure(candidate)
      const sameBaseUnit = (productMeasure?.baseUnit || null) === (candidateMeasure?.baseUnit || null)
      if (!sameBaseUnit || (!identityOnly
        && !hasCompatibleComparableType(product, candidate, classification, candidateClassification))) return null
      const offerPrices = (candidate.offers || [])
        .filter((offer) => offer.is_catalog_visible !== false)
        .map((offer) => Number(offer.cash_price ?? offer.cashPrice))
        .filter((price) => price > 0)
      if (!offerPrices.length) return null
      const priceData = normalizePrice(candidate, calculateMedian(offerPrices))
      return {
        product: candidate,
        score: (sameVariant ? 3 : 0) + (sameType ? 2 : 0) + (sameBaseUnit ? 1 : 0),
        priceData,
      }
    })
    .filter(Boolean)

  const identityCandidateProducts = hasIdentityGroup ? identityCandidates : []
  let candidates = collectCandidates(
    hasIdentityGroup ? identityCandidateProducts : peerCandidates,
    hasIdentityGroup,
  )
  if (!candidates.length && hasIdentityGroup) {
    hasIdentityGroup = false
    candidates = collectCandidates(peerCandidates, false)
  }

  candidates = candidates
    .sort((first, second) => second.score - first.score)
    .slice(0, 8)

  if (!candidates.length) return { level: 'subcategoria', references: [], referencePrice: 0, confidence: 'baja' }
  const normalizedCandidates = productMeasure
    ? candidates.filter(({ priceData }) => priceData.measure?.baseUnit === productMeasure.baseUnit)
    : []
  const productPrices = normalizedCandidates.length === candidates.length && productMeasure
    ? candidates.map(({ priceData }) => priceData.unitPrice).filter(Boolean)
    : candidates.map(({ priceData }) => priceData.price).filter(Boolean)
  const referencePrice = calculateMedian(productPrices)
  return {
    level: candidates.length >= 3 ? 'grupo_comparable' : 'subcategoria',
    references: candidates.map(({ product: reference, priceData }) => ({
      id: reference.id,
      name: reference.name,
      brand: reference.brands?.name || reference.brand || null,
      price: priceData.price,
      unitPrice: priceData.unitPrice,
      identityMatch: hasIdentityGroup,
    })),
    referenceGroup: hasIdentityGroup ? 'same_product' : 'product_peers',
    identityReferenceCount: hasIdentityGroup ? candidates.length : 0,
    referencePrice,
    normalized: Boolean(productMeasure && productPrices.length),
    confidence: candidates.length >= 3 ? 'alta' : 'media',
  }
}
