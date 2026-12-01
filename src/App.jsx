
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelectedCity } from './contexts/SelectedCityContext.jsx';
import { useCustomerAuth } from './contexts/CustomerAuthContext.jsx';
import { useLanguage } from './contexts/LanguageContext.jsx';
import { useLocation, useNavigate } from 'react-router-dom';
import { Header } from './components/Header.jsx';
import { HeroCategoryGrid } from './components/HeroCategoryGrid.jsx';
import ClearableSearchInput from './components/ClearableSearchInput.jsx'
import { ProductCard } from './components/ProductCard.jsx';
import StoreFilter from './components/StoreFilter.jsx'
import { apiUrl } from './config/api.js';
import { getTotalPages, getVisiblePageNumbers, PRODUCTS_PER_PAGE } from './utils/pagination.js';
import { buildProductsQuery } from './utils/catalogQuery.js';
import { hasActiveCatalogFilters, resetCatalogFilters } from './utils/catalogFilters.js';
import { isValidCatalogProduct } from './utils/validCatalogProducts.js';
import { CATALOG_PAGE_GROUP_SIZE, CATALOG_REQUEST_TIMEOUT_MS, fetchCachedCatalogResponse, fetchCatalogProductPageGroup, readCachedCatalogResponse } from './services/catalogResponseCache.js';
import { readStoredCategories, storeCategories } from './services/categoryStorageCache.js'
import { fetchProductAnalyses, fetchProductAnalysis } from './services/analysisApi.js';
import { resolveSelectedAnalysisProduct } from './utils/priceExplanationPresentation.js';
import { filterProductOffers, getProductPrice, isDiscountedOffer } from './utils/productOffers.js';
import { applyDiscoPromotionToProduct } from './utils/discoPromotionDisplay.js';
import { fetchDiscoPromotions } from './services/discoPromotionApi.js';
import { Heart, Search, SlidersHorizontal, ChevronRight, RotateCcw, ArrowLeft, Tag, ThumbsUp, AlertTriangle, Loader2, ChevronDown, ArrowDownAZ, ArrowDownWideNarrow, ArrowUpWideNarrow, Percent } from 'lucide-react';
import brandLogo from '../assets/Ar-Price/Logo_arprice.png';
import brandLogoDark from '../assets/Ar-Price/Logo_arprice_dark.png';
import LoginRequiredNotice from './components/LoginRequiredNotice.jsx'

const ReportPriceModal = lazy(() => import('./components/ReportPriceModal.jsx').then((module) => ({ default: module.ReportPriceModal })));
const ComparisonModal = lazy(() => import('./components/ComparisonModal.jsx').then((module) => ({ default: module.ComparisonModal })));
const SmartBasketModal = lazy(() => import('./components/SmartBasketModal.jsx').then((module) => ({ default: module.SmartBasketModal })));
const PriceExplanationModal = lazy(() => import('./components/PriceExplanationModal.jsx'));
const FavoritesPage = lazy(() => import('./pages/FavoritesPage.jsx'));

const SEARCH_DEBOUNCE_MS = 180;
const CATEGORIES_URL = apiUrl('/categories')

function attachProductAnalysis(product, analysis, preservePending = false) {
  return {
    ...product,
    analysis,
    priceStatusPending: preservePending && product.priceStatusPending,
    status: analysis.classification === 'PRECIO_NORMAL'
      ? 'EN_PRECIO'
      : analysis.classification || product.status,
    priceHistory: analysis.priceHistory || product.priceHistory,
  }
}

function getBasketItemDetails(product, selectedOffer = null) {
  const offer = selectedOffer
    ? {
        price: Number((selectedOffer.price ?? selectedOffer.cash_price ?? selectedOffer.cashPrice ?? product.currentPrice) || 0),
        storeId: selectedOffer.id ?? selectedOffer.storeId ?? (selectedOffer.supermarket || selectedOffer.storeName) ?? 'default',
        storeName: selectedOffer.supermarket ?? selectedOffer.storeName ?? product.primaryStore?.name ?? 'Precio actual',
        image: selectedOffer.image || product.primaryStore?.image || '',
      }
    : {
        price: Number(product.currentPrice || 0),
        storeId: product.primaryStore?.id || 'default',
        storeName: product.primaryStore?.name || 'Precio actual',
        image: product.primaryStore?.image || '',
      }

  return { offer, itemId: `${product.id}-${offer.storeId}-${offer.price}` }
}

function getDiscoveryPage(total, pageSize) {
  const totalPages = Math.ceil(total / pageSize)
  if (totalPages <= 1) return 1
  return Math.floor(Math.random() * (totalPages - 1)) + 2
}

function getBasketStorageKey(customerUser = null) {
  const accountId = customerUser?.id || customerUser?.user_id || customerUser?.uuid || customerUser?.uid
  return accountId ? `arprice_basket_user_${String(accountId)}` : 'arprice_basket_guest'
}

function readBasketForStorageKey(storageKey) {
  const legacyBasketKey = 'arprice_basket'

  try {
    const saved = localStorage.getItem(storageKey)
    if (saved) {
      const parsed = JSON.parse(saved)
      return Array.isArray(parsed) ? parsed : []
    }

    const legacySaved = localStorage.getItem(legacyBasketKey)
    if (storageKey === 'arprice_basket_guest' && legacySaved) {
      const parsed = JSON.parse(legacySaved)
      localStorage.setItem(storageKey, JSON.stringify(parsed))
      localStorage.removeItem(legacyBasketKey)
      return Array.isArray(parsed) ? parsed : []
    }

    return []
  } catch {
    return []
  }
}

function readBasketForUser(customerUser = null) {
  return readBasketForStorageKey(getBasketStorageKey(customerUser))
}

const SORT_OPTIONS = [
  { value: 'discount-desc', label: 'Mayor ahorro', icon: Percent },
  { value: 'price-asc', label: 'Menor precio', icon: ArrowDownWideNarrow },
  { value: 'price-desc', label: 'Mayor precio', icon: ArrowUpWideNarrow },
  { value: 'name-asc', label: 'Nombre A-Z', icon: ArrowDownAZ },
]

function SortMenu({ value, onChange }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const selectedOption = SORT_OPTIONS.find((option) => option.value === value) || SORT_OPTIONS[0];
  const SelectedIcon = selectedOption.icon;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((isOpen) => !isOpen)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-stone-700 dark:bg-stone-900 dark:text-white"
      >
        <span className="flex min-w-0 items-center gap-2">
          <SelectedIcon className="h-4 w-4 shrink-0 text-sky-500" aria-hidden="true" />
          <span className="truncate">{t(selectedOption.label)}</span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-stone-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-stone-200 bg-white p-1 shadow-xl dark:border-stone-700 dark:bg-stone-800" role="listbox" aria-label={t('Ordenar lista por')}>
          {SORT_OPTIONS.map((option) => {
            const OptionIcon = option.icon;
            const isSelected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors ${isSelected ? 'bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300' : 'text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-stone-700'}`}
              >
                <OptionIcon className="h-4 w-4 shrink-0 text-sky-500" aria-hidden="true" />
                <span>{t(option.label)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const { t } = useLanguage();
  const {
    user: customerUser,
    favorites,
    favoritesError,
    favoritesLoading,
    toggleFavorite: toggleCustomerFavorite,
  } = useCustomerAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const initialSearchParams = new URLSearchParams(location.search)
  const initialViewMode = location.pathname === '/favoritos'
    ? 'favorites'
    : location.pathname === '/buscar'
      ? 'products'
      : 'categories';
  const initialCategory = location.pathname === '/buscar'
    ? initialSearchParams.get('category') ?? 'todos'
    : location.pathname === '/'
      ? localStorage.getItem('arprice_selected_category') || 'todos'
      : 'todos'
  const initialRoutePage = Number(initialSearchParams.get('page'))
  const initialProductsPage = location.pathname === '/buscar'
    && Number.isSafeInteger(initialRoutePage)
    && initialRoutePage > 0
    ? initialRoutePage
    : 1
  const [viewMode, setViewMode] = useState(initialViewMode);
  const [darkMode, setDarkMode] = useState(() => {
    return (
      localStorage.getItem('arprice_theme') === 'dark' ||
      (!('arprice_theme' in localStorage) && window.matchMedia('(prefers-color-scheme: dark)').matches)
    );
  });

  const { selectedCity, setSelectedCity } = useSelectedCity();
  const [categories, setCategories] = useState(() => readStoredCategories(CATEGORIES_URL))
  const [taxonomy, setTaxonomy] = useState([])
  const [products, setProducts] = useState([])
  const [catalogTotal, setCatalogTotal] = useState(0)
  const [catalogTotalLoaded, setCatalogTotalLoaded] = useState(false)
  const [isLoadingProducts, setIsLoadingProducts] = useState(true)
  const [isNavigatingProductPages, setIsNavigatingProductPages] = useState(false)
  const [catalogLoadError, setCatalogLoadError] = useState(null)
  const [analysisLoadState, setAnalysisLoadState] = useState('idle')
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0)
  const catalogReferenceCache = useRef(null)
  const catalogTotalRequest = useRef(null)
  const discoPromotionRequestId = useRef(0)
  const handledComparisonNavigationKey = useRef(null)
  const lastCatalogRefreshKey = useRef(catalogRefreshKey)
  const analysisCache = useRef(new Map())
  const analysisRequests = useRef(new Map())
  const pendingStatusRefreshAttempts = useRef(0)
  const [productsPage, setProductsPage] = useState(initialProductsPage)
  const lastCatalogPage = useRef(null)
  const hasLoadedCatalogProducts = useRef(false)
  const [searchHistory, setSearchHistory] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('arprice_search_history') || '[]')
      return Array.isArray(saved) ? saved.filter(Boolean).slice(0, 6) : []
    } catch {
      return []
    }
  })
  const [storesList, setStoresList] = useState([])
  const [isLoadingStores, setIsLoadingStores] = useState(false)
  const [filters, setFilters] = useState({
    category: initialCategory,
    searchQuery: location.pathname === '/buscar' ? initialSearchParams.get('q') || '' : '',
    store: 'todos',
    subcategory: 'todos',
    priceStatus: location.pathname === '/buscar' && initialSearchParams.get('deals') === '1'
      ? 'OFERTA'
      : 'todos',
    sortBy: 'discount-desc',
    maxPrice: 1000000,
  });
  const sortBy = filters.sortBy
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportProduct, setReportProduct] = useState(null);
  const [favoriteActionError, setFavoriteActionError] = useState('');

  const [selectedProductForComparison, setSelectedProductForComparison] = useState(null);
  const [comparisonReturnPath, setComparisonReturnPath] = useState(null);
  const [selectedProductForExplanation, setSelectedProductForExplanation] = useState(null);
  const [basketOpen, setBasketOpen] = useState(false);
  const [loginNotice, setLoginNotice] = useState(null);
  const [favoritesOnlyView, setFavoritesOnlyView] = useState(location.pathname === '/favoritos');
  const updateFilters = (updater) => {
    setIsNavigatingProductPages(false)
    setProductsPage(1)
    setFilters(updater)
  }
  const openReportModal = (product = null) => {
    setReportProduct(product)
    setReportModalOpen(true)
  }

  useEffect(() => {
    if (!reportModalOpen || storesList.length) return
    let active = true
    setIsLoadingStores(true)
    fetchCachedCatalogResponse(apiUrl('/supermarkets'), { ttlMs: 300_000 })
      .then((data) => {
        if (!active) return
        setStoresList((Array.isArray(data) ? data : [])
          .filter((supermarket) => supermarket?.name?.trim())
          .map((supermarket) => ({
            id: supermarket.id || supermarket.name,
            name: supermarket.name.trim(),
            image: supermarket.image || '',
          })))
      })
      .catch((error) => {
        if (active && error.name !== 'AbortError') {
          console.error('Error loading supermarkets for price reports', error)
        }
      })
      .finally(() => {
        if (active) setIsLoadingStores(false)
      })
    return () => {
      active = false
    }
  }, [reportModalOpen, storesList.length])

  const loadCatalogTotal = () => {
    if (!catalogTotalRequest.current) {
      let request
      request = fetchCachedCatalogResponse(apiUrl('/products?page=1&limit=1&catalogOnly=true'), {
        ttlMs: 60_000,
      })
        .then((payload) => {
          const total = Number(payload?.total ?? 0)
          setCatalogTotal(total)
          setCatalogTotalLoaded(true)
          return total
        })
        .catch((error) => {
          console.error('Error loading catalog total', error)
          throw error
        })
        .finally(() => {
          if (catalogTotalRequest.current === request) {
            catalogTotalRequest.current = null
          }
        })
      catalogTotalRequest.current = request
      void request.catch(() => {})
    }
    return catalogTotalRequest.current
  }

  const prefetchCatalogTotal = () => {
    if (!catalogTotalLoaded) {
      void loadCatalogTotal().catch(() => {})
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setIsNavigatingProductPages(
      location.pathname === '/buscar' && hasLoadedCatalogProducts.current,
    )
    const routePage = Number(params.get('page'))
    setProductsPage(
      location.pathname === '/buscar' && Number.isSafeInteger(routePage) && routePage > 0
        ? routePage
        : location.pathname === '/'
          ? lastCatalogPage.current || 1
          : 1,
    )
    setViewMode(
      location.pathname === '/buscar'
        ? 'products'
        : location.pathname === '/favoritos'
          ? 'favorites'
          : 'categories'
    );
    setFavoritesOnlyView(location.pathname === '/favoritos');
    let routeFilters
    if (location.pathname === '/buscar') {
      routeFilters = {
        searchQuery: params.get('q') ?? '',
        category: params.get('category') ?? 'todos',
        subcategory: 'todos',
        priceStatus: params.get('deals') === '1' ? 'OFERTA' : 'todos',
      }
    } else if (location.pathname === '/') {
      routeFilters = {
        searchQuery: '',
        category: localStorage.getItem('arprice_selected_category') || 'todos',
        subcategory: 'todos',
        priceStatus: 'todos',
      }
    } else {
      routeFilters = {
        searchQuery: '',
        category: 'todos',
        subcategory: 'todos',
        priceStatus: 'todos',
      }
    }
    setFilters((previous) => (
      Object.entries(routeFilters).every(([key, value]) => previous[key] === value)
        ? previous
        : { ...previous, ...routeFilters }
    ))
  }, [location.pathname, location.search]);

  useEffect(() => {
    const product = location.state?.compareProduct
    if (!product || handledComparisonNavigationKey.current === location.key) return

    handledComparisonNavigationKey.current = location.key
    setComparisonReturnPath(location.state?.comparisonReturnTo === '/favoritos'
      ? '/favoritos'
      : null)
    setSelectedProductForComparison(product)
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null })
  }, [location.key, location.pathname, location.search, location.state, navigate])

  const closeComparison = () => {
    setSelectedProductForComparison(null)
    const returnPath = comparisonReturnPath
    setComparisonReturnPath(null)
    if (returnPath) navigate(returnPath, { replace: true })
  }

  const favoriteIdsKey = favoritesOnlyView ? favorites.join(',') : ''

  const basketStorageKey = getBasketStorageKey(customerUser);
  const [basket, setBasket] = useState(() => readBasketForUser(customerUser));

  useEffect(() => {
    setBasket(readBasketForStorageKey(basketStorageKey));
  }, [basketStorageKey]);

  useEffect(() => {
    localStorage.setItem(basketStorageKey, JSON.stringify(basket));
  }, [basket, basketStorageKey]);

  const handleSelectCategory = async (category) => {
    const selectedCategoryId = String(category)
    const isAllProducts = selectedCategoryId === 'todos'
    let total = catalogTotal
    if (isAllProducts && !catalogTotalLoaded) {
      try {
        total = await loadCatalogTotal()
      } catch {
        total = 0
      }
    }
    const discoveryPage = isAllProducts
      ? getDiscoveryPage(total, PRODUCTS_PER_PAGE)
      : 1
    localStorage.setItem('arprice_selected_category', selectedCategoryId)
    updateFilters((previous) => ({
      ...previous,
      category: selectedCategoryId,
      searchQuery: '',
      subcategory: 'todos',
    }));
    setProductsPage(discoveryPage)
    setFavoritesOnlyView(false);
    setViewMode('products');
    navigate(isAllProducts
      ? `/buscar?page=${discoveryPage}`
      : `/buscar?category=${encodeURIComponent(category)}`)
  };

  const navigateToSearch = () => {
    const query = filters.searchQuery.trim()
    if (query) {
      setSearchHistory((previous) => [
        query,
        ...previous.filter((item) => item !== query),
      ].slice(0, 6))
    }
    setFavoritesOnlyView(false)
    setViewMode('products')
    setIsNavigatingProductPages(hasLoadedCatalogProducts.current)
    const discoveryPage = query
      ? 1
      : lastCatalogPage.current || getDiscoveryPage(catalogTotal, PRODUCTS_PER_PAGE)
    setProductsPage(discoveryPage)
    navigate(query
      ? `/buscar?q=${encodeURIComponent(query)}`
      : `/buscar?page=${discoveryPage}`)
  }

  const handleQuickSearch = (query) => {
    const normalizedQuery = String(query || '').trim()
    updateFilters((previous) => ({
      ...previous,
      category: 'todos',
      searchQuery: normalizedQuery,
      subcategory: 'todos',
    }))
    if (normalizedQuery) {
      setSearchHistory((previous) => [
        normalizedQuery,
        ...previous.filter((item) => item !== normalizedQuery),
      ].slice(0, 6))
    }
    setFavoritesOnlyView(false)
    setViewMode('products')
    navigate(normalizedQuery ? `/buscar?q=${encodeURIComponent(normalizedQuery)}` : '/buscar')
  }

  const resetFilters = () => {
    updateFilters((previous) => ({
      ...previous,
      category: 'todos',
      searchQuery: '',
      store: 'todos',
      subcategory: 'todos',
      priceStatus: 'todos',
      sortBy: 'discount-desc',
      maxPrice: 1000000,
    }));
    setFavoritesOnlyView(false);
    setViewMode('categories');
    navigate('/');
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.body.classList.toggle('dark', darkMode);
    localStorage.setItem('arprice_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  // Keep the result index keyed by query and fetch only the requested page.
  useEffect(() => {
    let mounted = true
    const controller = new AbortController()
    let searchTimer
    const bypassProductCache = lastCatalogRefreshKey.current !== catalogRefreshKey
    lastCatalogRefreshKey.current = catalogRefreshKey
    setCatalogLoadError(null)
    const loadData = async () => {
      const requestTimeout = setTimeout(() => {
        controller.abort(new DOMException('Catalog request timed out', 'TimeoutError'))
      }, CATALOG_REQUEST_TIMEOUT_MS)
      try {
        if (viewMode === 'categories') {
          setIsLoadingProducts(true)
          const categoriesPromise = catalogReferenceCache.current
            ? Promise.resolve(catalogReferenceCache.current.categories)
            : fetchCachedCatalogResponse(CATEGORIES_URL, {
                signal: controller.signal,
                ttlMs: 300_000,
              })
          const categoriesData = await categoriesPromise
          if (!mounted) return
          const nextCategories = Array.isArray(categoriesData) ? categoriesData : []
          storeCategories(CATEGORIES_URL, nextCategories)
          setCategories(nextCategories)
          return
        }

        const query = buildProductsQuery({
          page: productsPage,
          limit: PRODUCTS_PER_PAGE,
          searchQuery: filters.searchQuery,
          category: filters.category,
          subcategory: filters.subcategory,
          store: filters.store,
          status: filters.priceStatus,
          sortBy,
          favoritesOnly: favoritesOnlyView,
          favoriteIds: favoriteIdsKey ? favoriteIdsKey.split(',') : [],
          maxPrice: filters.maxPrice,
        })
        const productsUrl = apiUrl(`/products?${query.toString()}`)
        setIsLoadingProducts(
          bypassProductCache || readCachedCatalogResponse(productsUrl) === null,
        )
        const referencesPromise = catalogReferenceCache.current
          ? Promise.resolve(catalogReferenceCache.current)
          : Promise.all([
            fetchCachedCatalogResponse(apiUrl('/taxonomy'), { signal: controller.signal, ttlMs: 300_000 }),
            fetchCachedCatalogResponse(apiUrl('/supermarkets'), { signal: controller.signal, ttlMs: 300_000 }),
          ]).then(([taxonomyData, supermarketsData]) => {
            const references = {
              categories: Array.isArray(taxonomyData) ? taxonomyData : [],
              taxonomy: Array.isArray(taxonomyData) ? taxonomyData : [],
              supermarkets: Array.isArray(supermarketsData) ? supermarketsData : [],
            }
            catalogReferenceCache.current = references
            return references
          })
        referencesPromise
          .then((references) => {
            if (!mounted) return
            storeCategories(CATEGORIES_URL, references.categories)
            setCategories(references.categories)
            setTaxonomy(references.taxonomy)
            setStoresList(references.supermarkets
              .filter((supermarket) => supermarket?.name?.trim())
              .map((supermarket) => ({
                id: supermarket.id || supermarket.name,
                name: supermarket.name.trim(),
                image: supermarket.image || '',
              })))
          })
          .catch((error) => {
            if (mounted && error.name !== 'AbortError') {
              console.error('Error loading catalog reference data', error)
            }
          })
        const productsResponsePromise = fetchCatalogProductPageGroup(productsUrl, {
          signal: controller.signal,
          bypassCache: bypassProductCache,
        })
        const productAnalysisPromise = productsResponsePromise
          .then((payload) => {
            const pageData = Array.isArray(payload) ? payload : payload?.data || []
            const productIds = [...new Set(pageData
              .filter((product) => isValidCatalogProduct(product))
              .map((product) => String(product.id))
              .filter((id) => /^[1-9]\d{0,18}$/.test(id)))]
            if (!productIds.length) return null

            const analysisController = new AbortController()
            const abortAnalysis = () => analysisController.abort(controller.signal.reason)
            controller.signal.addEventListener('abort', abortAnalysis, { once: true })
            const analysisTimeout = setTimeout(() => {
              analysisController.abort(new DOMException('Price analysis preload timed out', 'TimeoutError'))
            }, 10000)
            const analysisQuery = new URLSearchParams({ productIds: productIds.join(',') })
            const batchRequest = fetchProductAnalyses(
              apiUrl(`/analysis/products?${analysisQuery}`),
              { signal: analysisController.signal },
            )
              .then((analyses) => {
                analyses.forEach((analysis) => {
                  const productId = String(analysis.product.id)
                  if (productIds.includes(productId)) analysisCache.current.set(productId, analysis)
                })
                return analyses
              })
              .finally(() => {
                clearTimeout(analysisTimeout)
                controller.signal.removeEventListener('abort', abortAnalysis)
              })

            for (const productId of productIds) {
              const productRequest = batchRequest.then((analyses) => (
                analyses.find((analysis) => String(analysis.product.id) === productId) || null
              ))
              analysisRequests.current.set(productId, productRequest)
              const clearProductRequest = () => {
                if (analysisRequests.current.get(productId) === productRequest) {
                  analysisRequests.current.delete(productId)
                }
              }
              productRequest.then(clearProductRequest, clearProductRequest)
              productRequest.catch(() => {})
            }
            batchRequest.catch(() => {})
            return { productIds, batchRequest }
          })
          .catch(() => null)

        const productsResponse = await productsResponsePromise

        if (!mounted) return

        const pagePayload = productsResponse
        const pageData = Array.isArray(pagePayload) ? pagePayload : pagePayload?.data || []
        const total = Array.isArray(pagePayload)
          ? pageData.length
          : Number(pagePayload?.total ?? pageData.length)
        const validProducts = pageData.filter((product) => isValidCatalogProduct(product))
        const supermarkets = catalogReferenceCache.current?.supermarkets || []
        const supermarketImages = new Map((supermarkets || []).map((supermarket) => [supermarket.name, supermarket.image]))
        const enriched = validProducts.map((product) => {
          const offers = filterProductOffers(product, product.offers || [])
            .map((offer) => ({
              ...offer,
              price: Number(offer.cash_price ?? offer.cashPrice ?? offer.price ?? 0),
              listPrice: Number(offer.listPrice ?? offer.list_price ?? 0) || null,
              supermarket: offer.supermarket || offer.supermarket_name || offer.storeName || '',
              image: supermarketImages.get(offer.supermarket || offer.supermarket_name || offer.storeName) || '',
            }))
            .filter((offer) => Number.isFinite(offer.price) && offer.price > 0)
          const primary = offers.reduce(
            (lowest, offer) => (!lowest || offer.price < lowest.price ? offer : lowest),
            null,
          )
          const currentPrice = getProductPrice(product, offers)
          const avgMarketPrice = offers.length
            ? offers.reduce((sum, offer) => sum + offer.price, 0) / offers.length
            : Number(product.avgMarketPrice || 0)
          const discoPromotionEan = String(product.ean || '').replace(/\D/g, '')
          const discoOffer = offers.find((offer) => offer.supermarket.trim().toLowerCase() === 'disco')
          const shouldCheckDiscoPromotion = discoOffer
            && !isDiscountedOffer(discoOffer)
            && /^\d{8,14}$/.test(discoPromotionEan)
          return {
            ...product,
            brand: product.brand || product.brands?.name || '',
            subcategory: product.subcategory || product.subcategories?.name || '',
            currentPrice,
            primaryStore: primary
              ? {
                  name: primary.supermarket,
                  id: primary.id,
                  listPrice: primary.listPrice,
                  image: supermarketImages.get(primary.supermarket) || '',
                }
              : { name: '', id: null },
            primaryOffer: primary,
            avgMarketPrice,
            percentageDiff: avgMarketPrice
              ? ((avgMarketPrice - currentPrice) / avgMarketPrice) * 100
              : Number(product.percentageDiff || 0),
            status: product.status || 'PRECIO_NORMAL',
            analysis: product.analysis || null,
            priceHistory: product.priceHistory || [],
            otherStores: offers.filter((offer) => offer !== primary),
            unit: product.unit || '',
            discoPromotionEan: shouldCheckDiscoPromotion ? discoPromotionEan : '',
            discoPromotionSourceUrl: shouldCheckDiscoPromotion
              ? discoOffer.source_url || discoOffer.sourceUrl || ''
              : '',
            discoPromotionStatus: shouldCheckDiscoPromotion ? 'loading' : 'idle',
            discoPromotion: null,
          }
        })

        setProducts(enriched)
        setCatalogTotal(total)
        setCatalogTotalLoaded(true)
        setCatalogLoadError(null)
        lastCatalogPage.current = productsPage
        hasLoadedCatalogProducts.current = true
        void productAnalysisPromise
          .then((batch) => {
            if (!mounted || !batch) return
            return batch.batchRequest.then((analyses) => {
              if (!mounted) return
              const requestedIds = new Set(batch.productIds)
              const analysesById = new Map(analyses
                .filter((analysis) => requestedIds.has(String(analysis.product.id)))
                .map((analysis) => [String(analysis.product.id), analysis]))
              setProducts((current) => current.map((product) => {
                const analysis = analysesById.get(String(product.id))
                return analysis
                  ? attachProductAnalysis(product, analysis, true)
                  : product
              }))
            })
          })
          .catch((error) => {
            if (!mounted || error.name === 'AbortError') return
            console.error('No se pudieron precargar los análisis de la página:', error)
          })

        const stores = new Map()
        ;(supermarkets || []).forEach((supermarket) => {
          if (supermarket?.name) stores.set(supermarket.name, { id: supermarket.name, name: supermarket.name, image: supermarket.image || '' })
        })
        validProducts.forEach((product) => (product.offers || []).forEach((offer) => {
          const name = offer.supermarket || offer.supermarket_name || offer.storeName
          if (name && !stores.has(name)) stores.set(name, { id: name, name, image: supermarketImages.get(name) || '' })
        }))
        setStoresList([...stores.values()])

        const discoPromotionEans = [...new Set(
          enriched.map((product) => product.discoPromotionEan).filter(Boolean),
        )]
        const promotionRequestId = ++discoPromotionRequestId.current
        if (discoPromotionEans.length) {
          const applyPromotionResults = (results) => {
            if (promotionRequestId !== discoPromotionRequestId.current) return
            const resultsByEan = new Map(
              results.map((result) => [String(result.ean || ''), result]),
            )
            const requestedEans = new Set(discoPromotionEans)
            setProducts((current) => current.map((product) => {
              const ean = product.discoPromotionEan
              if (!ean || !requestedEans.has(ean)) return product
              const result = resultsByEan.get(ean)
              if (!result || result.status !== 'ready') {
                return { ...product, discoPromotionStatus: 'error', discoPromotion: null }
              }

              const updated = {
                ...product,
                discoPromotionStatus: 'ready',
                discoPromotion: result.promotion || null,
              }
              return result.promotion
                ? applyDiscoPromotionToProduct(updated, result.promotion)
                : updated
            }))
          }

          const sourceUrls = Object.fromEntries(enriched
            .filter((product) => product.discoPromotionEan && product.discoPromotionSourceUrl)
            .map((product) => [product.discoPromotionEan, product.discoPromotionSourceUrl]))
          fetchDiscoPromotions(discoPromotionEans, apiUrl('/products/disco-promotions-preview'), { sourceUrls })
            .then(applyPromotionResults)
            .catch((error) => {
              if (promotionRequestId !== discoPromotionRequestId.current) return
              console.error('No se pudieron cargar las promociones de Disco para el catálogo:', error)
              applyPromotionResults([])
            })
        }
      } catch (error) {
        if (!mounted) return
        const timedOut = error.name === 'TimeoutError'
          || controller.signal.reason?.name === 'TimeoutError'
          || error.code === 'CATALOG_QUERY_TIMEOUT'
        if (error.name === 'AbortError' && !timedOut) return
        controller.abort()
        console.error('Error loading data', error)
        setCatalogLoadError(timedOut ? 'timeout' : 'request')
        setProducts([])
        setCatalogTotal(0)
        setStoresList([])
      } finally {
        clearTimeout(requestTimeout)
        if (mounted) {
          setIsLoadingProducts(false)
          setIsNavigatingProductPages(false)
        }
      }
    }

    searchTimer = setTimeout(loadData, filters.searchQuery.trim() ? SEARCH_DEBOUNCE_MS : 0)
    return () => {
      mounted = false
      controller.abort()
      clearTimeout(searchTimer)
    }
  },   [filters, productsPage, sortBy, catalogRefreshKey, favoriteIdsKey, favoritesOnlyView, viewMode])

  useEffect(() => {
    analysisCache.current.clear()
  }, [catalogRefreshKey])

  useEffect(() => {
    if (!products.some((product) => product.priceStatusPending)) {
      pendingStatusRefreshAttempts.current = 0
      return undefined
    }
    if (pendingStatusRefreshAttempts.current >= 3) return undefined

    const refreshTimer = setTimeout(() => {
      pendingStatusRefreshAttempts.current += 1
      setCatalogRefreshKey((key) => key + 1)
    }, 5000)
    return () => clearTimeout(refreshTimer)
  }, [products])

  const activeAnalysisProductId = selectedProductForExplanation?.id ?? selectedProductForComparison?.id
  const activeAnalysisProduct = products.find(
    (product) => String(product.id) === String(activeAnalysisProductId),
  )
  const activeAnalysisHasSavedAnalysis = Boolean(activeAnalysisProduct?.analysis)
  const activeAnalysisPending = activeAnalysisProduct
    ? Boolean(activeAnalysisProduct.priceStatusPending)
    : Boolean(selectedProductForExplanation?.priceStatusPending || selectedProductForComparison?.priceStatusPending)
  const isPriceAnalysisActive = Boolean(selectedProductForExplanation || selectedProductForComparison)

  useEffect(() => {
    if (activeAnalysisProductId === undefined || activeAnalysisProductId === null) {
      setAnalysisLoadState('idle')
      return
    }

    const productId = String(activeAnalysisProductId)
    if (activeAnalysisPending
      && (activeAnalysisHasSavedAnalysis || analysisCache.current.has(productId))) {
      if (isPriceAnalysisActive) setAnalysisLoadState('loaded')
      return
    }
    if (!activeAnalysisPending && analysisCache.current.has(productId)) {
      if (isPriceAnalysisActive) setAnalysisLoadState('loaded')
      return
    }

    const controller = new AbortController()
    let active = true
    if (isPriceAnalysisActive) setAnalysisLoadState('loading')

    const sharedRequest = activeAnalysisPending ? null : analysisRequests.current.get(productId)
    const request = sharedRequest || fetchProductAnalysis(
      apiUrl(`/analysis/products/${encodeURIComponent(productId)}`),
      { signal: controller.signal, refresh: activeAnalysisPending },
    )
    if (!sharedRequest) {
      analysisRequests.current.set(productId, request)
      const clearProductRequest = () => {
        if (analysisRequests.current.get(productId) === request) {
          analysisRequests.current.delete(productId)
        }
      }
      request.then(clearProductRequest, clearProductRequest)
      request.catch(() => {})
    }

    request
      .then((analysis) => {
        if (!active) return
        if (analysis) {
          analysisCache.current.set(productId, analysis)
          setProducts((current) => current.map((product) => (
            String(product.id) !== productId
              ? product
              : attachProductAnalysis(product, analysis)
          )))
          setSelectedProductForExplanation((current) => (
            String(current?.id) === productId ? attachProductAnalysis(current, analysis) : current
          ))
          setSelectedProductForComparison((current) => (
            String(current?.id) === productId ? attachProductAnalysis(current, analysis) : current
          ))
        }
        if (isPriceAnalysisActive) setAnalysisLoadState('loaded')
      })
      .catch((error) => {
        if (!active || error.name === 'AbortError') return
        console.error('Error loading product price analysis', error)
        if (isPriceAnalysisActive) setAnalysisLoadState('error')
      })

    return () => {
      active = false
      if (!sharedRequest) controller.abort()
    }
  }, [activeAnalysisProductId, activeAnalysisHasSavedAnalysis, activeAnalysisPending, isPriceAnalysisActive, catalogRefreshKey])

  const toggleFavorite = (product) => {
    if (!customerUser) {
      setLoginNotice({
        message: 'Debes iniciar sesión en tu cuenta para guardar productos en favoritos.',
        nextPath: `${location.pathname}${location.search}`,
      })
      return
    }

    toggleCustomerFavorite(product.id)
      .then(() => {
        setFavoriteActionError('')
        if (favoritesOnlyView) setProductsPage(1)
      })
      .catch((error) => {
        console.error('Could not update account favorite', error)
        setFavoriteActionError(error.message || 'No se pudo actualizar el favorito.')
      })
  };

  const addToBasket = (product, selectedOffer = null) => {
    if (!customerUser) {
      setLoginNotice({
        message: 'Debes iniciar sesión en tu cuenta para agregar productos a la canasta.',
        nextPath: `${location.pathname}${location.search}`,
      })
      return
    }

    const { offer, itemId } = getBasketItemDetails(product, selectedOffer)

    setBasket((prev) => {
      const existing = prev.find((item) => item.id === itemId);
      if (existing) {
        return prev.map((item) =>
          item.id === itemId ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { id: itemId, product, quantity: 1, selectedOffer: offer }];
    });
  };

  const removeBasketUnit = (product, selectedOffer = null) => {
    const { itemId } = getBasketItemDetails(product, selectedOffer)
    const basketItem = basket.find((item) => item.id === itemId)
    if (basketItem) updateBasketQuantity(basketItem.id, -1)
  }

  const getBasketQuantity = (product, selectedOffer = null) => {
    const { itemId } = getBasketItemDetails(product, selectedOffer)
    return basket.find((item) => item.id === itemId)?.quantity || 0
  }

  const updateBasketQuantity = (itemId, delta) => {
    setBasket((prev) =>
      prev
        .map((item) => {
          if (item.id === itemId) {
            const newQty = item.quantity + delta;
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter(Boolean)
    );
  };

  const removeFromBasket = (itemId) => {
    setBasket((prev) => prev.filter((item) => item.id !== itemId));
  };

  const clearBasket = () => {
    setBasket([]);
  };

  const filteredProducts = products
  const favoriteIds = useMemo(() => new Set(favorites.map(String)), [favorites])
  const favoriteProducts = useMemo(
    () => filteredProducts.filter((product) => favoriteIds.has(String(product.id))),
    [favoriteIds, filteredProducts],
  )

  useEffect(() => {
    localStorage.setItem('arprice_search_history', JSON.stringify(searchHistory))
  }, [searchHistory])

  const totalPages = useMemo(
    () => getTotalPages(catalogTotal, PRODUCTS_PER_PAGE),
    [catalogTotal],
  );
  const visiblePages = useMemo(() => getVisiblePageNumbers(productsPage, totalPages, 1), [productsPage, totalPages]);
  const paginatedProducts = useMemo(
    () => filteredProducts,
    [filteredProducts],
  );
  const prefetchProductPage = useCallback((page) => {
    if (page < 1 || page > totalPages || page === productsPage) return
    const query = buildProductsQuery({
      page,
      limit: PRODUCTS_PER_PAGE,
      searchQuery: filters.searchQuery,
      category: filters.category,
      subcategory: filters.subcategory,
      store: filters.store,
      status: filters.priceStatus,
      sortBy,
      favoritesOnly: favoritesOnlyView,
      favoriteIds: favoriteIdsKey ? favoriteIdsKey.split(',') : [],
      maxPrice: filters.maxPrice,
    })
    fetchCatalogProductPageGroup(apiUrl(`/products?${query.toString()}`))
      .catch((error) => {
        if (error.name !== 'AbortError') {
          console.error('Could not prefetch an adjacent catalog page', { page, error })
        }
      })
  }, [
    favoriteIdsKey,
    favoritesOnlyView,
    filters.category,
    filters.maxPrice,
    filters.priceStatus,
    filters.searchQuery,
    filters.store,
    filters.subcategory,
    productsPage,
    sortBy,
    totalPages,
  ])

  const navigateProductPage = (page) => {
    const nextPage = Math.min(totalPages, Math.max(1, page))
    if (nextPage === productsPage) return
    setIsNavigatingProductPages(true)
    setProductsPage(nextPage)
  }

  useEffect(() => {
    if (viewMode !== 'products' || isLoadingProducts || catalogLoadError || !products.length) return
    prefetchProductPage(productsPage - 1)
    prefetchProductPage(productsPage + 1)
    const pagesPerGroup = Math.floor(CATALOG_PAGE_GROUP_SIZE / PRODUCTS_PER_PAGE)
    const nextGroupPage = Math.ceil(productsPage / pagesPerGroup) * pagesPerGroup + 1
    if (productsPage >= nextGroupPage - 1 && nextGroupPage !== productsPage + 1) {
      prefetchProductPage(nextGroupPage)
    }
  }, [catalogLoadError, isLoadingProducts, prefetchProductPage, products.length, productsPage, viewMode])

  useEffect(() => {
    if (productsPage > totalPages) {
      setProductsPage(totalPages);
    }
  }, [productsPage, totalPages]);

  useEffect(() => {
    document.getElementById('products-grid')?.scrollIntoView({ block: 'start' });
  }, [productsPage]);

  const currentCategoryName = categories.find((c) => c.id === filters.category)?.name || 'Todos los productos';
  const selectedTaxonomyCategory = taxonomy.find((category) => String(category.id) === String(filters.category));
  const availableSubcategories = selectedTaxonomyCategory?.subcategories || [];
  const explanationProduct = resolveSelectedAnalysisProduct(
    selectedProductForExplanation,
    products,
  );
  const comparisonProduct = resolveSelectedAnalysisProduct(
    selectedProductForComparison,
    products,
  );
  const comparisonModal = comparisonProduct && (
    <Suspense fallback={null}>
      <ComparisonModal
        product={comparisonProduct}
        stores={storesList}
        onClose={closeComparison}
        onAddToBasket={addToBasket}
        onRemoveFromBasket={removeBasketUnit}
        getBasketQuantity={getBasketQuantity}
        isInBasket={basket.some((item) => item.product.id === comparisonProduct.id)}
        onExplain={(product) => setSelectedProductForExplanation(product)}
      />
    </Suspense>
  );

  if (comparisonReturnPath === '/favoritos') {
    return (
      <>
        <Suspense fallback={null}>
          <FavoritesPage />
        </Suspense>
        {comparisonModal}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100 font-sans transition-colors duration-200">
      <Header
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        selectedCity={selectedCity}
        setSelectedCity={setSelectedCity}
        basketCount={basket.reduce((acc, i) => acc + i.quantity, 0)}
        onOpenBasket={() => setBasketOpen(true)}
        favoritesCount={favorites.length}
        onOpenFavorites={() => {
          if (!customerUser) {
            setLoginNotice({
              message: 'Debes iniciar sesión en tu cuenta para ver tus favoritos.',
              nextPath: '/favoritos',
            })
            return
          }
          setProductsPage(1)
          setFavoritesOnlyView(true);
          setViewMode('favorites');
          navigate('/favoritos', { replace: true });
        }}
        onOpenSharedLists={() => {
          if (!customerUser) {
            setLoginNotice({
              message: 'Debes iniciar sesión en tu cuenta para acceder a las listas compartidas.',
              nextPath: '/listas-compartidas',
            })
            return
          }
          navigate('/listas-compartidas')
        }}
        onResetView={resetFilters}
        categories={categories}
        selectedCategory={filters.category}
        onSelectCategory={handleSelectCategory}
        isAdminPage={false}
      />

      {loginNotice && (
        <LoginRequiredNotice
          message={loginNotice.message}
          nextPath={loginNotice.nextPath}
          onClose={() => setLoginNotice(null)}
        />
      )}

      {(favoriteActionError || (customerUser && favoritesError)) && (
        <p className="mx-auto mt-4 max-w-7xl px-4 text-sm font-semibold text-rose-600 dark:text-rose-400" role="alert">
          {t(favoriteActionError || favoritesError)}
        </p>
      )}
      {customerUser && favoritesLoading && (
        <p className="sr-only" role="status">{t('Cargando favoritos...')}</p>
      )}

      {viewMode === 'favorites' ? (
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
          <div className="bg-white dark:bg-stone-800 rounded-3xl border border-rose-200/80 dark:border-rose-900/80 p-5 shadow-xs sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 dark:bg-rose-950/80 dark:text-rose-300 flex items-center justify-center">
                  <Heart className="w-6 h-6 fill-current" />
                </div>
                <div>
                  <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-rose-600 dark:text-rose-400">{t('Tu selección')}</p>
                  <h1 className="mt-1 text-2xl sm:text-3xl font-black text-stone-900 dark:text-white">{t('Favoritos')}</h1>
                </div>
              </div>
              <button
                onClick={() => {
                  setViewMode('categories');
                  navigate('/');
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                {t('Volver a Categorías')}
              </button>
            </div>
          </div>

          {favoriteProducts.length === 0 ? (
            <div className="bg-white dark:bg-stone-800 rounded-3xl p-12 text-center border border-stone-200/80 dark:border-stone-700/80 space-y-4">
              <div className="w-16 h-16 bg-rose-100 dark:bg-rose-950/80 text-rose-600 dark:text-rose-300 rounded-2xl flex items-center justify-center mx-auto">
                <Heart className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-bold text-stone-900 dark:text-white">{t('no hay favoritos agregados')}</h2>
              <p className="text-sm text-stone-500 dark:text-stone-400 max-w-md mx-auto">{t('Agrega productos a tu lista de favoritos para verlos aquí.')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
              {favoriteProducts.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  onCompare={(p) => setSelectedProductForComparison(p)}
                  onReport={openReportModal}
                  onToggleFavorite={toggleFavorite}
                  isFavorite={favorites.includes(String(product.id))}
                  onAddToBasket={addToBasket}
                  isInBasket={basket.some((item) => item.product.id === product.id)}
                />
              ))}
            </div>
          )}
        </main>
      ) : viewMode === 'categories' ? (
        <>
          <HeroCategoryGrid
            categories={categories}
            isLoadingCategories={isLoadingProducts && categories.length === 0}
            selectedCategory={filters.category}
            onSelectCategory={handleSelectCategory}
            onPrefetchAllProducts={prefetchCatalogTotal}
            searchQuery={filters.searchQuery}
            setSearchQuery={(value) => updateFilters((prev) => ({ ...prev, searchQuery: value }))}
            onSearchSubmit={navigateToSearch}
            onQuickSearch={handleQuickSearch}
            searchHistory={searchHistory}
            onSelectSearch={handleQuickSearch}
            onRemoveSearch={(query) => setSearchHistory((previous) => previous.filter((item) => item !== query))}
            onClearSearch={() => setSearchHistory([])}
          />

        </>
      ) : (
        <main id="products-section" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          <div className="bg-white dark:bg-stone-800 p-4 rounded-3xl border border-stone-200/80 dark:border-stone-700/80 shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <button
                onClick={() => {
                  setViewMode('categories');
                  navigate('/');
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 dark:hover:bg-sky-900/80 text-sky-700 dark:text-sky-300 font-bold text-xs sm:text-sm border border-sky-200/80 dark:border-sky-800 transition-all cursor-pointer w-fit"
              >
                <ArrowLeft className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>{t('Volver a Categorías')}</span>
              </button>
              <div className="flex items-center gap-2 text-xs font-semibold text-stone-500 dark:text-stone-400">
                <span className="text-stone-400">{t('Categoría activa:')}</span>
                <span className="px-3 py-1.5 rounded-full bg-sky-600 text-white font-extrabold text-xs">
                  {favoritesOnlyView ? `❤️ ${t('Favoritos')}` : t(currentCategoryName)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-stone-800 p-4 rounded-2xl border border-stone-200/80 dark:border-stone-700/80 shadow-xs">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-stone-500 dark:text-stone-400">
              <button onClick={resetFilters} className="hover:text-sky-600 dark:hover:text-sky-400 transition-colors cursor-pointer">
                {t('Inicio')}
              </button>
              <ChevronRight className="w-4 h-4 text-stone-400" />
              <span className="text-stone-900 dark:text-white font-bold">{favoritesOnlyView ? `❤️ ${t('Mis Favoritos')}` : t(currentCategoryName)}</span>
              {filters.searchQuery && (
                <>
                  <ChevronRight className="w-4 h-4 text-stone-400" />
                  <span className="text-sky-600 dark:text-sky-400 italic">"{filters.searchQuery}"</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold text-stone-600 dark:text-stone-300">
                {t('Mostrando ')}<strong className="text-sky-600 dark:text-sky-400 font-extrabold">{paginatedProducts.length}</strong>{t(' productos · Página ')}{productsPage}{t(' de ')}{totalPages}
              </span>
              {(hasActiveCatalogFilters(filters) || favoritesOnlyView) && (
                <button
                  onClick={() => {
                    updateFilters(resetCatalogFilters(filters, { preserveCategory: true }));
                    setFavoritesOnlyView(false);
                  }}
                  className="flex items-center gap-1 text-rose-500 hover:underline font-bold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t('Limpiar Filtros')}</span>
                </button>
              )}
            </div>
          </div>

          <section className="rounded-3xl border border-sky-300 bg-sky-50/70 p-4 shadow-sm dark:border-sky-700 dark:bg-sky-950/30 sm:p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-sky-600 dark:text-sky-400">{t('Explorar por rubro')}</p>
                <h2 className="mt-1 text-lg font-black text-stone-900 dark:text-white">{t('Categorías principales')}</h2>
              </div>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-2 snap-x snap-mandatory">
              <button
                type="button"
                aria-pressed={filters.category === 'todos' && !favoritesOnlyView}
                onClick={() => handleSelectCategory('todos')}
                className={`min-w-[150px] flex-1 snap-start min-h-20 rounded-xl border-2 p-2 text-center transition-all ${
                  filters.category === 'todos' && !favoritesOnlyView
                    ? 'border-sky-600 bg-sky-600 text-white shadow-md ring-2 ring-sky-300 dark:border-sky-500 dark:bg-sky-600 dark:ring-sky-500'
                    : 'border-stone-300 bg-white text-stone-900 shadow-sm hover:border-sky-400 hover:shadow-md focus:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-400 dark:border-stone-600 dark:bg-stone-800 dark:text-white dark:focus:bg-stone-800'
                }`}
              >
                <span className="block text-sm font-black leading-tight">{t('Todos')}</span>
              </button>
              {categories.map((category) => {
                const isSelected = filters.category === category.id && !favoritesOnlyView
                return (
                  <button
                    key={category.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectCategory(category.id)}
                    className={`min-w-[150px] flex-1 snap-start min-h-20 rounded-xl border-2 p-2 text-center transition-all ${
                      isSelected
                        ? 'border-sky-600 bg-sky-600 text-white shadow-md ring-2 ring-sky-300 dark:border-sky-500 dark:bg-sky-600 dark:ring-sky-500'
                        : 'border-stone-300 bg-white text-stone-900 shadow-sm hover:border-sky-400 hover:shadow-md focus:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-400 dark:border-stone-600 dark:bg-stone-800 dark:text-white dark:focus:bg-stone-800'
                    }`}
                  >
                    <span className={`block text-sm font-black leading-tight ${isSelected ? 'text-white' : 'text-stone-900 dark:text-white'}`}>{t(category.name)}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <div className="bg-white dark:bg-stone-800 p-4 sm:p-5 rounded-3xl border border-stone-200/80 dark:border-stone-700/80 shadow-xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-stone-100 dark:border-stone-700/60">
              <h3 className="text-sm font-bold text-stone-900 dark:text-white flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>{t('Panel de Búsqueda y Filtros')}</span>
              </h3>
              <div className="text-xs font-semibold text-stone-400">{t('Ubicación:')} {selectedCity}</div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-[11px] font-extrabold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-1">{t('Buscar Producto o Marca')}</label>

                <div className="relative">
                  <ClearableSearchInput
                    type="text"
                    value={filters.searchQuery}
                    clearLabel={t('Limpiar búsqueda')}
                    onChange={(e) => updateFilters((prev) => ({ ...prev, searchQuery: e.target.value }))}
                    onClear={() => updateFilters((prev) => ({ ...prev, searchQuery: '' }))}
                    placeholder={t('Ej: Leche, coca')}
                    className="w-full pl-9 pr-3 py-2.5 bg-stone-50 dark:bg-stone-900 border border-stone-200 dark:border-stone-700 rounded-xl text-xs text-stone-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500 font-medium"
                  />
                  <Search className="w-4 h-4 text-stone-400 absolute left-3 top-3" />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-extrabold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-1">{t('Filtrar por Comercio')}</label>
                <StoreFilter
                  stores={storesList}
                  value={filters.store}
                  selectedCity={selectedCity}
                  onChange={(store) => updateFilters((previous) => ({ ...previous, store }))}
                />
              </div>

              <div>
                <label className="block text-[11px] font-extrabold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-1">{t('Subcategoría')}</label>
                <select
                  value={filters.subcategory}
                  onChange={(e) => updateFilters((prev) => ({ ...prev, subcategory: e.target.value }))}
                  disabled={filters.category === 'todos'}
                  className="w-full px-3 py-2.5 bg-stone-50 dark:bg-stone-900 border border-stone-200 dark:border-stone-700 rounded-xl text-xs text-stone-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500 font-bold disabled:opacity-60"
                >
                  <option value="todos">{t('Todas las subcategorías')}</option>
                  {availableSubcategories.map((subcategory) => (
                    <option key={subcategory.id} value={subcategory.id}>{t(subcategory.name)} ({subcategory.productCount || 0})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-extrabold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-1">{t('Ordenar Lista Por')}</label>
                <SortMenu
                  value={filters.sortBy}
                  onChange={(sortBy) => updateFilters((prev) => ({ ...prev, sortBy }))}
                />

              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-stone-100 dark:border-stone-700/50">
              <span className="text-[11px] font-extrabold text-stone-400 uppercase tracking-wider">{t('Filtros rápidos:')}</span>
              <button
                type="button"
                 onClick={() => updateFilters((prev) => ({ ...prev, priceStatus: 'todos' }))}
                 aria-pressed={filters.priceStatus === 'todos'}
                 className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs transition-all duration-150 ${filters.priceStatus === 'todos' ? 'border-stone-400 bg-stone-100 font-semibold text-stone-900 shadow-sm ring-1 ring-stone-300 dark:border-stone-500 dark:bg-stone-700 dark:text-white dark:ring-stone-600' : 'border-stone-200 bg-white font-medium text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}
               >
                 {t('Todos')}
               </button>
               <button
                 type="button"
                 onClick={() => updateFilters((prev) => ({ ...prev, priceStatus: 'OFERTA' }))}
                 aria-pressed={filters.priceStatus === 'OFERTA'}
                 className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs transition-all duration-150 ${filters.priceStatus === 'OFERTA' ? 'border-emerald-400 bg-emerald-100 font-semibold text-emerald-900 shadow-sm ring-1 ring-emerald-300 dark:border-emerald-600 dark:bg-emerald-950/80 dark:text-emerald-200 dark:ring-emerald-800' : 'border-emerald-100 bg-emerald-50 font-medium text-emerald-700 hover:border-emerald-200 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-950/80'}`}
              >
                <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                {t('En oferta')}
              </button>
              <button
                type="button"
                onClick={() => updateFilters((prev) => ({ ...prev, priceStatus: 'EN_PRECIO' }))}
                aria-pressed={filters.priceStatus === 'EN_PRECIO'}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs transition-all duration-150 ${filters.priceStatus === 'EN_PRECIO' ? 'border-sky-400 bg-sky-100 font-semibold text-sky-900 shadow-sm ring-1 ring-sky-300 dark:border-sky-600 dark:bg-sky-950/80 dark:text-sky-200 dark:ring-sky-800' : 'border-sky-100 bg-sky-50 font-medium text-sky-700 hover:border-sky-200 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-950/80'}`}
              >
                <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                {t('En precio')}
              </button>
              <button
                type="button"
                onClick={() => updateFilters((prev) => ({ ...prev, priceStatus: 'INFLADO' }))}
                aria-pressed={filters.priceStatus === 'INFLADO'}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs transition-all duration-150 ${filters.priceStatus === 'INFLADO' ? 'border-rose-400 bg-rose-100 font-semibold text-rose-900 shadow-sm ring-1 ring-rose-300 dark:border-rose-600 dark:bg-rose-950/80 dark:text-rose-200 dark:ring-rose-800' : 'border border-rose-100 bg-rose-50 font-medium text-rose-700 hover:border-rose-200 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300 dark:hover:bg-rose-950/80'}`}
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                {t('Inflado')}
              </button>
            </div>
          </div>

          {isLoadingProducts && products.length === 0 ? (
            <div className="bg-white dark:bg-stone-800 rounded-3xl p-12 text-center border border-sky-200 dark:border-sky-800 space-y-4" role="status" aria-live="polite">
              <div className="w-16 h-16 bg-sky-100 dark:bg-sky-950/80 text-sky-600 dark:text-sky-400 rounded-2xl flex items-center justify-center mx-auto">
                <Loader2 className="w-8 h-8 animate-spin" aria-hidden="true" />
              </div>
              <h3 className="text-xl font-bold text-stone-900 dark:text-white">{t('Cargando productos')}</h3>
              <p className="text-sm text-stone-500 dark:text-stone-400 max-w-md mx-auto">{t('Estamos actualizando los productos de esta categoría.')}</p>
            </div>
          ) : catalogLoadError ? (
            <div className="flex flex-col items-center gap-4 rounded-3xl border border-amber-300 bg-amber-50 p-10 text-center text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100" role="alert">
              <AlertTriangle className="h-10 w-10" aria-hidden="true" />
              <div>
                <h3 className="text-xl font-bold">{t('No se pudieron cargar los productos actuales.')}</h3>
                <p className="mt-2 text-sm">
                  {catalogLoadError === 'timeout'
                    ? t('La consulta superó el tiempo de espera del catálogo. Puede ser una demora temporal del servicio; intenta nuevamente.')
                    : t('No fue posible completar la consulta del catálogo. Intenta nuevamente.')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCatalogRefreshKey((key) => key + 1)}
                className="rounded-xl bg-amber-700 px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500"
              >
                {t('Reintentar búsqueda')}
              </button>
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="bg-white dark:bg-stone-800 rounded-3xl p-12 text-center border border-stone-200/80 dark:border-stone-700/80 space-y-4">
              <div className="w-16 h-16 bg-sky-100 dark:bg-sky-950/80 text-sky-600 dark:text-sky-400 rounded-2xl flex items-center justify-center mx-auto">
                <Search className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-stone-900 dark:text-white">
                {favoritesOnlyView ? 'no hay favoritos agregados' : 'No encontramos productos con los filtros seleccionados'}
              </h3>
              <p className="text-sm text-stone-500 dark:text-stone-400 max-w-md mx-auto">{t('Intenta cambiar los términos de búsqueda o restablecer los filtros para ver todos los productos.')}</p>
              <button
                onClick={() => {
                  updateFilters(resetCatalogFilters(filters));
                  setFavoritesOnlyView(false);
                }}
                className="px-6 py-2.5 bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-xl text-xs transition-colors cursor-pointer"
              >
                Restablecer Filtros
              </button>
            </div>
          ) : (
            <>
              {isLoadingProducts && !isNavigatingProductPages && (
                <p className="flex items-center gap-2 text-sm font-semibold text-sky-700 dark:text-sky-300" role="status" aria-live="polite">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {t('Actualizando resultados…')}
                </p>
              )}
              <div
                id="products-grid"
                className="grid scroll-mt-20 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6"
                aria-busy={isLoadingProducts}
              >
                {paginatedProducts.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    onCompare={(p) => setSelectedProductForComparison(p)}
                    onReport={openReportModal}
                    onExplain={(p) => setSelectedProductForExplanation(p)}
                    onToggleFavorite={toggleFavorite}
                    isFavorite={favorites.includes(String(product.id))}
                    onAddToBasket={addToBasket}
                    isInBasket={basket.some((i) => i.product.id === product.id)}
                  />
                ))}
              </div>

              {totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-4">
                  <button
                    type="button"
                    onPointerEnter={() => prefetchProductPage(productsPage - 1)}
                    onFocus={() => prefetchProductPage(productsPage - 1)}
                    onClick={() => navigateProductPage(productsPage - 1)}
                    disabled={productsPage === 1}
                    className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  >
                    {t('Anterior')}
                  </button>
                  {visiblePages.map((page) => (
                    <button
                      key={page}
                      type="button"
                      onPointerEnter={() => prefetchProductPage(page)}
                      onFocus={() => prefetchProductPage(page)}
                      onClick={() => navigateProductPage(page)}
                      className={`min-w-10 rounded-lg border px-3 py-2 text-xs font-bold ${productsPage === page ? 'border-sky-600 bg-sky-600 text-white' : 'border-stone-200 bg-white text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200'}`}
                    >
                      {page}
                    </button>
                  ))}
                  <button
                    type="button"
                    onPointerEnter={() => prefetchProductPage(productsPage + 1)}
                    onFocus={() => prefetchProductPage(productsPage + 1)}
                    onClick={() => navigateProductPage(productsPage + 1)}
                    disabled={productsPage === totalPages}
                    className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  >
                    {t('Siguiente')}
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      )}

      <footer className="mt-16 border-t border-stone-200/80 bg-white py-12 dark:border-stone-800 dark:bg-stone-900">
        <div className="mx-auto max-w-7xl space-y-8 px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-6 border-b border-stone-100 pb-8 dark:border-stone-800 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-4 sm:gap-5">
              <img
                src={darkMode ? brandLogoDark : brandLogo}
                alt="AR-PRICE"
                className={`h-16 w-auto max-w-[160px] shrink-0 object-contain transition-transform duration-200 hover:scale-[1.03] ${
                  darkMode ? 'mix-blend-screen' : ''
                }`}
              />
              <span className="h-12 w-px shrink-0 bg-stone-200 dark:bg-stone-700" aria-hidden="true" />
              <p className="max-w-md text-sm leading-relaxed text-stone-600 dark:text-stone-300">
                {t('Plataforma colaborativa e independiente para comparar precios y encontrar mejores opciones.')}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button onClick={() => openReportModal()} className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-500">
                {t('Reportar precio')}
              </button>
            </div>
          </div>
          <div className="flex flex-col items-center justify-between gap-4 text-xs font-medium text-stone-400 sm:flex-row">
            <p>© {new Date().getFullYear()} Ar-Price Argentina</p>
            <p>{t('Ubicación activa:')} <strong className="text-sky-600 dark:text-sky-400">{selectedCity}</strong></p>
          </div>
        </div>
      </footer>

      {comparisonModal}

      {selectedProductForExplanation && (
        <Suspense fallback={null}>
          <PriceExplanationModal
            product={explanationProduct}
            analysisLoadState={analysisLoadState}
            onClose={() => setSelectedProductForExplanation(null)}
          />
        </Suspense>
      )}

      {basketOpen && (
        <Suspense fallback={null}>
          <SmartBasketModal
            basket={basket}
            onClose={() => setBasketOpen(false)}
            onUpdateQuantity={updateBasketQuantity}
            onRemoveItem={removeFromBasket}
            onClearBasket={clearBasket}
          />
        </Suspense>
      )}

      {reportModalOpen && (
        <Suspense fallback={null}>
          <ReportPriceModal
            onClose={() => setReportModalOpen(false)}
            selectedCity={selectedCity}
            stores={storesList}
            storesLoading={isLoadingProducts || isLoadingStores}
            product={reportProduct}
          />
        </Suspense>
      )}
    </div>

  );
}
