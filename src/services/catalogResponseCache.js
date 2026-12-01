const DEFAULT_TTL_MS = 30_000
export const CATALOG_REQUEST_TIMEOUT_MS = 65_000
export const CATALOG_PAGE_GROUP_SIZE = 40
const MAX_ENTRIES = 40
const responses = new Map()
const pendingRequests = new Map()
let productResponseGeneration = 0
const RETRYABLE_PRODUCT_STATUSES = new Set([502, 503, 504])

function isProductCatalogUrl(url) {
  return String(url).split('?')[0].endsWith('/products')
}

export function invalidateCatalogProductResponses() {
  productResponseGeneration += 1
  const urls = new Set([...responses.keys(), ...pendingRequests.keys()])
  for (const url of urls) {
    if (!isProductCatalogUrl(url)) continue
    responses.delete(url)
    pendingRequests.delete(url)
  }
}

function rememberResponse(url, value, ttlMs) {
  responses.delete(url)
  responses.set(url, { value, expiresAt: Date.now() + ttlMs })
  while (responses.size > MAX_ENTRIES) responses.delete(responses.keys().next().value)
}

export function readCachedCatalogResponse(url) {
  const entry = responses.get(url)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    responses.delete(url)
    return null
  }
  responses.delete(url)
  responses.set(url, entry)
  return entry.value
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason || new DOMException('Request aborted', 'AbortError'))

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason || new DOMException('Request aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export function fetchCachedCatalogResponse(url, {
  signal,
  ttlMs = DEFAULT_TTL_MS,
  bypassCache = false,
  timeoutMs = CATALOG_REQUEST_TIMEOUT_MS,
  fetchImpl = fetch,
} = {}) {
  if (!bypassCache) {
    const cached = readCachedCatalogResponse(url)
    if (cached !== null) return raceWithAbort(Promise.resolve(cached), signal)
  }

  let request = pendingRequests.get(url)
  if (!request) {
    const isProductRequest = isProductCatalogUrl(url)
    const generation = isProductRequest ? productResponseGeneration : null
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(new DOMException('Catalog request timed out', 'TimeoutError')), timeoutMs)
    const requestEntry = {}
    requestEntry.promise = fetchImpl(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const payload = await response.json()
          const error = new Error(typeof payload?.error === 'string'
            ? payload.error
            : `Catalog request failed with status ${response.status}`)
          error.status = response.status
          error.code = typeof payload?.code === 'string' ? payload.code : null
          throw error
        }
        const payload = await response.json()
        if (!isProductRequest || productResponseGeneration === generation) {
          rememberResponse(url, payload, ttlMs)
        }
        return payload
      })
      .finally(() => {
        clearTimeout(timeoutId)
        if (pendingRequests.get(url) === requestEntry) {
          pendingRequests.delete(url)
        }
      })
    pendingRequests.set(url, requestEntry)
    request = requestEntry
  }

  return raceWithAbort(request.promise, signal)
}

export async function fetchCatalogProductPage(url, options = {}) {
  try {
    return await fetchCachedCatalogResponse(url, options)
  } catch (error) {
    if (!isProductCatalogUrl(url)
      || error?.code === 'CATALOG_QUERY_TIMEOUT'
      || !RETRYABLE_PRODUCT_STATUSES.has(Number(error?.status))
      || options.signal?.aborted) {
      throw error
    }

    await new Promise((resolve) => setTimeout(resolve, 200))
    return fetchCachedCatalogResponse(url, options)
  }
}

export async function fetchCatalogProductPageGroup(url, options = {}) {
  const requestedUrl = new URL(url, globalThis.location?.origin || 'http://catalog.local')
  const requestedPage = Math.max(1, Math.floor(Number(requestedUrl.searchParams.get('page')) || 1))
  const requestedLimit = Math.max(1, Math.floor(Number(requestedUrl.searchParams.get('limit')) || 20))
  const pagesPerGroup = Math.floor(CATALOG_PAGE_GROUP_SIZE / requestedLimit)
  if (pagesPerGroup < 2) return fetchCatalogProductPage(url, options)

  if (!options.bypassCache && readCachedCatalogResponse(url) !== null) {
    return fetchCachedCatalogResponse(url, options)
  }

  const groupIndex = Math.floor((requestedPage - 1) / pagesPerGroup)
  const firstGroupPage = groupIndex * pagesPerGroup + 1
  const batchUrl = new URL(requestedUrl)
  batchUrl.searchParams.set('page', String(groupIndex + 1))
  batchUrl.searchParams.set('limit', String(requestedLimit * pagesPerGroup))
  const cacheGeneration = productResponseGeneration
  const payload = await fetchCatalogProductPage(batchUrl.toString(), options)
  if (!payload || !Array.isArray(payload.data)) return payload

  const total = Number.isFinite(Number(payload.total))
    ? Number(payload.total)
    : payload.data.length
  const totalPages = Math.ceil(total / requestedLimit)
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  let requestedPagePayload = null

  for (let pageOffset = 0; pageOffset < pagesPerGroup; pageOffset += 1) {
    const page = firstGroupPage + pageOffset
    if (page > totalPages) break

    const pagePayload = {
      ...payload,
      data: payload.data.slice(pageOffset * requestedLimit, (pageOffset + 1) * requestedLimit),
      total,
      page,
      limit: requestedLimit,
    }
    const pageUrl = new URL(requestedUrl)
    pageUrl.searchParams.set('page', String(page))
    if (cacheGeneration === productResponseGeneration) {
      rememberResponse(pageUrl.toString(), pagePayload, ttlMs)
    }
    if (page === requestedPage) requestedPagePayload = pagePayload
  }

  return requestedPagePayload || {
    ...payload,
    data: [],
    total,
    page: requestedPage,
    limit: requestedLimit,
  }
}
