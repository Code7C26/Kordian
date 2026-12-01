import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CATALOG_REQUEST_TIMEOUT_MS,
  fetchCatalogProductPage,
  fetchCatalogProductPageGroup,
  fetchCachedCatalogResponse,
  invalidateCatalogProductResponses,
  readCachedCatalogResponse,
} from './catalogResponseCache.js'

test('shares pending requests and returns cached catalog responses', async () => {
  const url = `https://catalog.test/products?case=${Date.now()}`
  let requestCount = 0
  const fetchImpl = async () => {
    requestCount += 1
    await new Promise((resolve) => setTimeout(resolve, 5))
    return { ok: true, json: async () => ({ data: ['product'] }) }
  }

  const [first, second] = await Promise.all([
    fetchCachedCatalogResponse(url, { fetchImpl }),
    fetchCachedCatalogResponse(url, { fetchImpl }),
  ])
  const cached = await fetchCachedCatalogResponse(url, { fetchImpl })

  assert.deepEqual(first, { data: ['product'] })
  assert.deepEqual(second, first)
  assert.deepEqual(cached, first)
  assert.equal(requestCount, 1)
  assert.deepEqual(readCachedCatalogResponse(url), first)
})

test('does not cache failed catalog responses', async () => {
  const url = `https://catalog.test/products?failure=${Date.now()}`
  const fetchImpl = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Service unavailable' }),
  })

  await assert.rejects(
    fetchCachedCatalogResponse(url, { fetchImpl }),
    (error) => error.status === 503 && error.message === 'Service unavailable',
  )
  assert.equal(readCachedCatalogResponse(url), null)
})

test('retries a transient server error once for a catalog product page', async () => {
  const url = `https://catalog.test/products?retry=${Date.now()}`
  let requestCount = 0
  const fetchImpl = async () => {
    requestCount += 1
    if (requestCount === 1) {
      return { ok: false, status: 503, json: async () => ({ error: 'Service unavailable' }) }
    }
    return { ok: true, json: async () => ({ data: ['product'] }) }
  }

  assert.deepEqual(await fetchCatalogProductPage(url, { fetchImpl }), { data: ['product'] })
  assert.equal(requestCount, 2)
})

test('does not retry non-server errors for catalog product pages', async () => {
  const url = `https://catalog.test/products?no-retry=${Date.now()}`
  let requestCount = 0
  const fetchImpl = async () => {
    requestCount += 1
    return { ok: false, status: 400, json: async () => ({ error: 'Bad request' }) }
  }

  await assert.rejects(fetchCatalogProductPage(url, { fetchImpl }), (error) => error.status === 400)
  assert.equal(requestCount, 1)
})

test('does not repeat catalog queries after an application server error', async () => {
  const url = `https://catalog.test/products?server-error=${Date.now()}`
  let requestCount = 0
  const fetchImpl = async () => {
    requestCount += 1
    return { ok: false, status: 500, json: async () => ({ error: 'Internal error' }) }
  }

  await assert.rejects(fetchCatalogProductPage(url, { fetchImpl }), (error) => error.status === 500)
  assert.equal(requestCount, 1)
})

test('does not retry a database timeout and preserves its code for the UI', async () => {
  const url = `https://catalog.test/products?timeout-code=${Date.now()}`
  let requestCount = 0
  const fetchImpl = async () => {
    requestCount += 1
    return {
      ok: false,
      status: 504,
      json: async () => ({
        error: 'Catalog query exceeded the database statement timeout',
        code: 'CATALOG_QUERY_TIMEOUT',
      }),
    }
  }

  await assert.rejects(
    fetchCatalogProductPage(url, { fetchImpl }),
    (error) => error.status === 504 && error.code === 'CATALOG_QUERY_TIMEOUT',
  )
  assert.equal(requestCount, 1)
})

test('caches a group of catalog pages from one larger response', async () => {
  const url = `https://catalog.test/products?page=1&limit=20&group=${Date.now()}`
  let requestCount = 0
  const fetchImpl = async (requestUrl) => {
    requestCount += 1
    const params = new URL(requestUrl).searchParams
    const page = Number(params.get('page'))
    const limit = Number(params.get('limit'))
    const firstId = (page - 1) * limit + 1
    const data = Array.from({ length: Math.min(limit, 123 - firstId + 1) }, (_, index) => ({
      id: firstId + index,
    }))
    return { ok: true, json: async () => ({ data, total: 123, page, limit }) }
  }

  const firstPage = await fetchCatalogProductPageGroup(url, { fetchImpl })
  const secondPageUrl = url.replace('page=1', 'page=2')
  const secondPage = await fetchCatalogProductPageGroup(secondPageUrl, {
    fetchImpl: async () => {
      throw new Error('Expected the page to be cached')
    },
  })
  const sixthPageUrl = url.replace('page=1', 'page=6')
  const sixthPage = await fetchCatalogProductPageGroup(sixthPageUrl, { fetchImpl })
  const lastPageUrl = url.replace('page=1', 'page=7')
  const lastPage = await fetchCatalogProductPageGroup(lastPageUrl, { fetchImpl })

  assert.deepEqual(firstPage.data.map((product) => product.id), Array.from({ length: 20 }, (_, index) => index + 1))
  assert.deepEqual(secondPage.data.map((product) => product.id), Array.from({ length: 20 }, (_, index) => index + 21))
  assert.deepEqual(sixthPage.data.map((product) => product.id), Array.from({ length: 20 }, (_, index) => index + 101))
  assert.deepEqual(lastPage.data.map((product) => product.id), [121, 122, 123])
  assert.equal(firstPage.total, 123)
  assert.equal(secondPage.page, 2)
  assert.equal(sixthPage.page, 6)
  assert.equal(lastPage.page, 7)
  assert.equal(lastPage.limit, 20)
  assert.equal(requestCount, 3)
})

test('expires cached catalog responses', async () => {
  const url = `https://catalog.test/products?expiry=${Date.now()}`
  await fetchCachedCatalogResponse(url, {
    ttlMs: 1,
    fetchImpl: async () => ({ ok: true, json: async () => ['product'] }),
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(readCachedCatalogResponse(url), null)
})

test('invalidates cached and in-flight product responses after a grouping decision', async () => {
  const url = `https://catalog.test/products?grouping=${Date.now()}`
  let resolveFirstRequest
  let requestCount = 0
  const fetchImpl = () => {
    requestCount += 1
    if (requestCount === 1) {
      return new Promise((resolve) => {
        resolveFirstRequest = () => resolve({ ok: true, json: async () => ['stale'] })
      })
    }
    return Promise.resolve({ ok: true, json: async () => ['fresh'] })
  }

  const staleRequest = fetchCachedCatalogResponse(url, { fetchImpl })
  invalidateCatalogProductResponses()
  const freshRequest = fetchCachedCatalogResponse(url, { fetchImpl })
  assert.deepEqual(await freshRequest, ['fresh'])
  resolveFirstRequest()
  assert.deepEqual(await staleRequest, ['stale'])
  assert.deepEqual(readCachedCatalogResponse(url), ['fresh'])
  assert.equal(requestCount, 2)
})

test('times out slow requests and allows a later retry', async () => {
  const url = `https://catalog.test/products?timeout=${Date.now()}`
  const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

  assert.equal(CATALOG_REQUEST_TIMEOUT_MS, 65_000)
  await assert.rejects(
    fetchCachedCatalogResponse(url, { fetchImpl, timeoutMs: 5 }),
    (error) => error.name === 'TimeoutError',
  )
  assert.equal(readCachedCatalogResponse(url), null)

  const retry = await fetchCachedCatalogResponse(url, {
    fetchImpl: async () => ({ ok: true, json: async () => ['retry'] }),
  })
  assert.deepEqual(retry, ['retry'])
})
