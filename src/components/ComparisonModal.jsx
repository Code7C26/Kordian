import { useEffect, useRef, useState } from 'react';
import { X, Store, Calendar, Info, LoaderCircle, MapPin, Minus, TriangleAlert } from 'lucide-react';
import { formatCurrency } from '../utils/formatters';
import { getProductOffers } from '../utils/productOffers';
import { apiUrl } from '../config/api.js';
import { fetchDiscoPromotions } from '../services/discoPromotionApi.js';
import { ProductImage } from './ProductImage';
import { customerApiFetch } from '../config/api.js';
import { useLanguage, useProductNameTranslator } from '../contexts/LanguageContext.jsx';
import { SupermarketLogo } from './SupermarketLogo.jsx'
import { filterDisplayPriceHistory } from '../utils/priceHistoryDisplay.js';
import { applyDiscoPromotionToOffers } from '../utils/discoPromotionDisplay.js';
import { useSelectedCity } from '../contexts/SelectedCityContext.jsx';
import { fetchSupermarketLocations } from '../services/supermarketLocations.js';
import { fetchProductPriceHistory } from '../services/analysisApi.js';

export function ComparisonModal({ product, stores = [], onClose, onAddToBasket, onRemoveFromBasket, getBasketQuantity, onExplain, onReportPriceInflated }) {
  const [selectedPeriod, setSelectedPeriod] = useState(null);
  const [priceHistoryRequest, setPriceHistoryRequest] = useState({
    productId: '',
    records: null,
    error: null,
  });
  const [discoPromotionCheck, setDiscoPromotionCheck] = useState({ key: '', status: 'idle', promotion: null });
  const [locationDialog, setLocationDialog] = useState(null);
  const locationRequestId = useRef(0);
  const { selectedCity } = useSelectedCity();
  const { language, t } = useLanguage();
  const translateProductName = useProductNameTranslator([product?.name]);
  const dateLocale = language === 'en' ? 'en-US' : 'es-AR';
  const productId = product?.id === null || product?.id === undefined ? '' : String(product.id);
  const storeImages = new Map(stores.map((store) => [
    String(store.name || '').trim().toLocaleLowerCase(),
    store.image,
  ]));
  const sortedStores = getProductOffers(product || {}).map((store) => ({
    ...store,
    image: store.image
      || storeImages.get(String(store.supermarket || '').trim().toLocaleLowerCase())
      || '',
  }));
  const discoOffer = sortedStores.find((offer) => (
    String(offer.supermarket || offer.storeName || '').trim().toLowerCase() === 'disco'
  ));
  const discoSourceUrl = String(
    discoOffer?.source_url
    || discoOffer?.sourceUrl
    || product?.source_url
    || product?.sourceUrl
    || '',
  );
  const discoEan = String(product?.ean || '').replace(/\D/g, '');
  const promotionKey = discoOffer
    && discoSourceUrl
    && discoEan
    ? JSON.stringify([discoSourceUrl, discoEan])
    : '';

  useEffect(() => {
    if (!productId) {
      setPriceHistoryRequest({ productId: '', records: null, error: null });
      return undefined;
    }

    const controller = new AbortController();
    let active = true;
    setPriceHistoryRequest({ productId, records: null, error: null });
    fetchProductPriceHistory(
      apiUrl(`/products/${encodeURIComponent(productId)}/price-history`),
      { signal: controller.signal },
    )
      .then((records) => {
        if (active) setPriceHistoryRequest({ productId, records, error: null });
      })
      .catch((error) => {
        if (!active || error.name === 'AbortError') return;
        console.error('No se pudo cargar el historial completo del producto:', error);
        setPriceHistoryRequest({ productId, records: null, error });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [productId]);

  useEffect(() => {
    if (!promotionKey) {
      setDiscoPromotionCheck({ key: '', status: 'idle', promotion: null });
      return undefined;
    }

    if (product?.discoPromotionStatus === 'ready') {
      setDiscoPromotionCheck({
        key: promotionKey,
        status: 'ready',
        promotion: product.discoPromotion || null,
      });
      return undefined;
    }

    let active = true;
    setDiscoPromotionCheck({ key: promotionKey, status: 'loading', promotion: null });

    fetchDiscoPromotions(
      [discoEan],
      apiUrl('/products/disco-promotions-preview'),
      { sourceUrls: { [discoEan]: discoSourceUrl } },
    )
      .then(([result]) => {
        if (result?.status !== 'ready') {
          throw result?.error || new Error('No se pudo verificar la promoción de Disco');
        }
        return result.promotion || null;
      })
      .then((promotion) => {
        if (active) setDiscoPromotionCheck({ key: promotionKey, status: 'ready', promotion });
      })
      .catch((error) => {
        if (!active) return;
        console.error('No se pudo verificar la promoción de Disco:', error);
        setDiscoPromotionCheck({ key: promotionKey, status: 'error', promotion: null });
      });

    return () => {
      active = false;
    };
  }, [
    promotionKey,
    discoSourceUrl,
    discoEan,
    product?.discoPromotionStatus,
    product?.discoPromotion,
  ]);

  useEffect(() => {
    if (!locationDialog) return undefined;

    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        locationRequestId.current += 1;
        setLocationDialog(null);
      }
    };

    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [locationDialog]);

  if (!product) return null;
  const displayName = translateProductName(product.name);
  const productMetadata = [...new Set([
    product.brand || product.brands?.name,
    product.categories?.name || product.category?.name || (typeof product.category === 'string' ? product.category : ''),
    product.subcategory || product.subcategories?.name,
  ].map((value) => String(value || '').trim()).filter(Boolean))];
  const activePromotionCheck = discoPromotionCheck.key === promotionKey
    ? discoPromotionCheck
    : { key: promotionKey, status: promotionKey ? 'loading' : 'idle', promotion: null };
  const displayStores = activePromotionCheck.status === 'ready' && activePromotionCheck.promotion
    ? applyDiscoPromotionToOffers(sortedStores, activePromotionCheck.promotion)
    : sortedStores;
  const cheapestStore = displayStores[0] || { price: 0, supermarket: '' };
  const promotionConditionsUnknown = Boolean(
    promotionKey
    && (activePromotionCheck.status !== 'ready' || activePromotionCheck.promotion?.conditionsVerified === false),
  );
  const historyRequestMatchesProduct = priceHistoryRequest.productId === productId;
  const hasCompleteHistory = historyRequestMatchesProduct && Array.isArray(priceHistoryRequest.records);
  const rawHistory = hasCompleteHistory
    ? priceHistoryRequest.records
    : Array.isArray(product.priceHistory) ? product.priceHistory : [];
  const activeOfferIds = new Set(sortedStores
    .map((offer) => offer.id)
    .filter((offerId) => offerId !== null && offerId !== undefined)
    .map(String));
  const linkedHistory = rawHistory.filter((point) => {
    const offerId = point.offerId ?? point.offer_id;
    return offerId === null || offerId === undefined || activeOfferIds.has(String(offerId));
  });
  const history = filterDisplayPriceHistory(linkedHistory, sortedStores);
  const hasFilteredHistory = history.length !== rawHistory.length;
  const serverPeriods = Array.isArray(product.analysis?.pricePeriods) ? product.analysis.pricePeriods : [];
  const historyByDate = history
    .map((point, index) => ({ ...point, timestamp: new Date(point.date).getTime(), originalIndex: index }))
    .filter((point) => Number.isFinite(point.timestamp) && (Number(point.avgPrice || 0) > 0 || Number(point.minPrice || 0) > 0))
    .sort((first, second) => first.timestamp - second.timestamp || first.originalIndex - second.originalIndex)
  const lastPriceByOffer = new Map()
  const datedHistory = historyByDate.filter((point) => {
    if (point.offerId === null || point.offerId === undefined) return true
    const price = Number(point.avgPrice || point.minPrice || 0)
    const normalizedPrice = Number(price.toFixed(2))
    const offerId = String(point.offerId)
    if (lastPriceByOffer.get(offerId) === normalizedPrice) return false
    lastPriceByOffer.set(offerId, normalizedPrice)
    return true
  })
  const latestHistoryTime = datedHistory.length ? Math.max(...datedHistory.map((point) => point.timestamp)) : 0;
  const threeMonthsAgo = latestHistoryTime ? new Date(latestHistoryTime) : null;
  threeMonthsAgo?.setMonth(threeMonthsAgo.getMonth() - 3);
  const recentHistory = datedHistory.filter((point) => !threeMonthsAgo || point.timestamp >= threeMonthsAgo.getTime());
  const firstHistoryTime = recentHistory.length ? Math.min(...recentHistory.map((point) => point.timestamp)) : 0;
  const periodDuration = recentHistory.length ? Math.max(24 * 60 * 60 * 1000, latestHistoryTime - firstHistoryTime) : 0;
  const blockDuration = periodDuration / 4 || 1;
  const historyBlocks = Array.from({ length: 4 }, (_, blockIndex) => {
    const periodStart = firstHistoryTime + blockIndex * blockDuration;
    const periodEnd = blockIndex === 3 ? latestHistoryTime : firstHistoryTime + (blockIndex + 1) * blockDuration;
    const points = recentHistory.filter((point) => point.timestamp >= periodStart && (blockIndex === 3 ? point.timestamp <= periodEnd : point.timestamp < periodEnd));
    const averagePrice = points.length ? points.reduce((sum, point) => sum + Number(point.avgPrice || point.minPrice || 0), 0) / points.length : 0;
    const minimumPrice = points.length ? Math.min(...points.map((point) => Number(point.minPrice || point.avgPrice || 0))) : 0;
    const previousPeriodStart = firstHistoryTime + (blockIndex - 1) * blockDuration;
    const previousPeriodEnd = firstHistoryTime + blockIndex * blockDuration;
    const previousPoints = blockIndex > 0
      ? recentHistory.filter((point) => point.timestamp >= previousPeriodStart && point.timestamp < previousPeriodEnd)
      : [];
    const previousAverage = previousPoints.length
      ? previousPoints.reduce((sum, point) => sum + Number(point.avgPrice || point.minPrice || 0), 0) / previousPoints.length
      : 0;
    const changePercent = previousAverage && averagePrice ? ((averagePrice - previousAverage) / previousAverage) * 100 : null;
    return { avgPrice: averagePrice, minPrice: minimumPrice, periodStart, periodEnd, changePercent };
  });
  const fallbackVisiblePeriods = historyBlocks
    .filter((period) => period.avgPrice > 0 || period.minPrice > 0)
    .map((period, index, periods) => ({
      ...period,
      changePercent: index > 0 && periods[index - 1].avgPrice > 0 && period.avgPrice > 0
        ? ((period.avgPrice - periods[index - 1].avgPrice) / periods[index - 1].avgPrice) * 100
        : null,
    }));
  const displayPeriods = !hasCompleteHistory && !hasFilteredHistory && serverPeriods.length === 4 ? serverPeriods.map((period) => ({
    ...period,
    avgPrice: period.averagePrice || 0,
    minPrice: period.minimumPrice || 0,
  })) : fallbackVisiblePeriods;
  const visiblePeriods = displayPeriods.filter((period) => period.recordCount > 0 || period.avgPrice > 0 || period.minPrice > 0);
  const hasHistoryReferences = visiblePeriods.length > 0;
  const evolutionAvailable = visiblePeriods.length >= 2;
  const maxHistPrice = hasHistoryReferences ? Math.max(...visiblePeriods.map((point) => point.avgPrice || 0)) : 1;
  const isOffer = product.status === 'OFERTA';
  const isInflated = product.status === 'INFLADO' || product.status === 'AUMENTO_ATIPICO';
  const statusLabel = t(isOffer
    ? 'En oferta'
    : isInflated
      ? 'Inflado'
      : 'En precio');
  const selectedPeriodRecords = selectedPeriod
    ? datedHistory
      .map((record) => ({ ...record, price: Number(record.avgPrice || record.minPrice || 0) }))
      .sort((first, second) => {
        const firstStore = sortedStores.find((store) => String(store.id) === String(first.offerId));
        const secondStore = sortedStores.find((store) => String(store.id) === String(second.offerId));
        return (firstStore?.supermarket || 'Supermercado').localeCompare(secondStore?.supermarket || 'Supermercado', 'es')
          || first.timestamp - second.timestamp;
      })
      .filter((record) => record.timestamp >= new Date(selectedPeriod.periodStart).getTime()
        && record.timestamp <= new Date(selectedPeriod.periodEnd).getTime())
      .map((record) => {
        const previousRecord = datedHistory
          .map((candidate) => ({ ...candidate, price: Number(candidate.avgPrice || candidate.minPrice || 0) }))
          .filter((candidate) => candidate.timestamp < record.timestamp && String(candidate.offerId) === String(record.offerId))
          .sort((first, second) => second.timestamp - first.timestamp)[0];
        return {
          ...record,
          isNewPrice: !previousRecord,
          changePercent: previousRecord?.price ? ((record.price - previousRecord.price) / previousRecord.price) * 100 : null,
        };
      })
    : [];

  const showStoreLocations = async (store) => {
    const storeName = store.supermarket || store.storeName || t('Sin nombre');
    const storeDetails = { name: storeName, image: store.image };
    const city = selectedCity;
    const requestId = ++locationRequestId.current;
    setLocationDialog({ store: storeDetails, city, addresses: [], loading: true, error: '' });

    try {
      const addresses = await fetchSupermarketLocations(city, storeName, customerApiFetch);
      if (locationRequestId.current === requestId) {
        setLocationDialog({ store: storeDetails, city, addresses, loading: false, error: '' });
      }
    } catch (error) {
      console.error('Branch addresses could not be loaded from the comparison modal', { store: storeName, city, error });
      if (locationRequestId.current === requestId) {
        const errorMessage = /failed to fetch|fetch failed|network/i.test(error.message || '')
          ? t('No se pudieron cargar las direcciones. Intenta nuevamente.')
          : error.message || t('No se pudieron cargar las direcciones. Intenta nuevamente.');
        setLocationDialog({ store: storeDetails, city, addresses: [], loading: false, error: errorMessage });
      }
    }
  };

  const closeLocationDialog = () => {
    locationRequestId.current += 1;
    setLocationDialog(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-900/60 backdrop-blur-sm animate-fade-in overflow-y-auto">
      <div className="relative w-full max-w-3xl bg-white dark:bg-stone-800 rounded-3xl shadow-2xl border border-stone-200 dark:border-stone-700 overflow-hidden my-8" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between p-6 border-b border-stone-200/80 dark:border-stone-700/80 bg-stone-50/50 dark:bg-stone-900/40">
          <div className="flex items-center gap-4">
            <ProductImage src={product.image} alt={displayName} productName={displayName} productCategory={product.categories?.name || product.category?.name || product.category || product.subcategory} iconSize="large" className="w-24 h-24 rounded-2xl border border-stone-200 dark:border-stone-700 shrink-0" />
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-sky-600 dark:text-sky-400 uppercase tracking-wider">
                {productMetadata.map((label, index) => (
                  <span key={`${label}-${index}`} className="inline-flex items-center gap-2">
                    {index > 0 && <span aria-hidden="true">•</span>}
                    <span>{label}</span>
                  </span>
                ))}
              </div>
              <h2 className="text-xl font-bold text-stone-900 dark:text-white leading-tight">{displayName}</h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                {sortedStores.length === 1
                  ? t('Precio disponible en 1 comercio')
                  : <>{t('Precios disponibles en ')}{sortedStores.length} {t('comercios')}</>}
              </p>
            </div>
          </div>

          <button onClick={onClose} className="p-2 rounded-xl text-stone-400 hover:text-stone-600 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-stone-700 transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto custom-scrollbar">
          <div>
            <h3 className="text-sm font-bold text-stone-900 dark:text-white mb-3 flex items-center gap-2">
              <Store className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              <span>{t('Comparador de Precios por Tienda')}</span>
            </h3>
            <div className="space-y-2.5">
              {displayStores.map((store, index) => {
                const hasComparison = displayStores.length > 1 && !promotionConditionsUnknown;
                const isCheapest = hasComparison && index === 0;
                const isMostExpensive = hasComparison && index === displayStores.length - 1;
                const diffFromCheapest = hasComparison ? (store.price || 0) - (cheapestStore.price || 0) : 0;
                const basketQuantity = getBasketQuantity?.(product, store) || 0;
                return (
                  <div
                    key={store.id || index}
                    className={`p-4 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isCheapest
                        ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 shadow-xs'
                        : isMostExpensive
                        ? 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900'
                        : 'bg-stone-50/60 dark:bg-stone-900/60 border-stone-200/80 dark:border-stone-800'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <SupermarketLogo
                        name={store.supermarket || store.storeName || t('Sin nombre')}
                        image={store.image}
                        className="h-10 w-16"
                      />
                      <span className="min-w-0 max-w-32 truncate text-sm font-semibold text-stone-700 dark:text-stone-200">
                        {store.supermarket || store.storeName || t('Sin nombre')}
                      </span>
                      <button
                        type="button"
                        onClick={() => { void showStoreLocations(store) }}
                        title={`${t('Ver direcciones de sucursales')} ${store.supermarket || store.storeName || t('Sin nombre')} ${t('en')} ${selectedCity}`}
                        aria-label={`${t('Ver direcciones de sucursales')} ${store.supermarket || store.storeName || t('Sin nombre')} ${t('en')} ${selectedCity}`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sky-700 transition-colors hover:bg-sky-50 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:text-sky-300 dark:hover:bg-stone-700"
                      >
                        <MapPin className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <div className="flex-1 text-center">
                        <div className="flex items-center justify-center gap-2 flex-wrap">
                          {isCheapest && <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white font-extrabold text-[10px]">{t('MÁS BARATO')}</span>}
                          {isMostExpensive && <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white font-extrabold text-[10px]">{t('MÁS CARO')}</span>}
                        </div>
                      </div>
                    </div>
                      <div className="flex items-center justify-between sm:justify-end gap-4 border-t sm:border-0 border-stone-200/60 dark:border-stone-800 pt-2 sm:pt-0">
                      {hasComparison && !isCheapest && <span className="text-xs text-rose-600 dark:text-rose-400 font-semibold">+{formatCurrency(diffFromCheapest)}</span>}
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          {Number(store.listPrice) > Number(store.price) && (
                            <p className="text-xs text-stone-500 line-through">
                              {formatCurrency(store.listPrice)}
                            </p>
                          )}
                          <span className={`text-xl font-black ${isCheapest ? 'text-emerald-700 dark:text-emerald-400' : isMostExpensive ? 'text-rose-600 dark:text-rose-400' : 'text-stone-900 dark:text-white'}`}>
                            {formatCurrency(store.price || 0)}
                          </span>
                        </div>
                        <div className="ml-2 flex items-center gap-1">
                          {onRemoveFromBasket && (
                            <button
                              type="button"
                              onClick={() => onRemoveFromBasket(product, store)}
                              disabled={!basketQuantity}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
                              title={t('Quitar una unidad de la canasta')}
                              aria-label={`${t('Quitar una unidad de la canasta')}: ${displayName}`}
                            >
                              <Minus className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                          {onAddToBasket && <button
                            type="button"
                            onClick={() => onAddToBasket(product, store)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-sky-600 text-sm font-bold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
                            title={t('Agregar esta oferta a la canasta')}
                            aria-label={`${t('Agregar esta oferta a la canasta')}: ${displayName}`}
                          >
                            +
                          </button>}
                          <span
                            className="inline-flex h-8 min-w-8 items-center justify-center rounded-md border border-sky-200 bg-sky-50 px-2 text-sm font-bold tabular-nums text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
                            aria-label={`${basketQuantity} ${t('unidades en la canasta')}`}
                            title={t('Cantidad en la canasta')}
                          >
                            {basketQuantity}
                          </span>
                        </div>
                        {onReportPriceInflated && (
                          <button
                            type="button"
                            onClick={() => onReportPriceInflated(product, store)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 text-rose-600 transition-colors hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300 dark:hover:bg-rose-900/70"
                            title={`Reportar precio de ${store.supermarket || store.storeName || 'este comercio'}`}
                            aria-label={`${t('Reportar precio inflado de ')}${displayName} ${t('en ')}${store.supermarket || store.storeName || t('este comercio')}`}
                          >
                            <TriangleAlert className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-stone-50 dark:bg-stone-900/70 p-5 rounded-2xl border border-stone-200/80 dark:border-stone-800 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="font-bold text-sm text-stone-900 dark:text-white flex items-center gap-2"><Calendar className="w-4 h-4 text-sky-600 dark:text-sky-400" /> <span>{t('Historial de Precios (Hasta 90 días)')}</span></h4>
                <p className="text-xs text-stone-500 dark:text-stone-400">{t('Evolución del precio promedio y mejor precio encontrado')}</p>
                {historyRequestMatchesProduct && priceHistoryRequest.records === null && !priceHistoryRequest.error && (
                  <p className="text-xs text-stone-500 dark:text-stone-400" role="status">{t('Cargando historial de todos los comercios...')}</p>
                )}
                {historyRequestMatchesProduct && priceHistoryRequest.error && (
                  <p className="text-xs text-amber-700 dark:text-amber-300" role="status">{t('No se pudo cargar el historial completo por comercio; se muestran los registros disponibles del análisis.')}</p>
                )}
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="text-xs font-semibold px-2.5 py-1 bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 rounded-lg">{t('Ref. Promedio:')} {formatCurrency(product.avgMarketPrice || 0)}</span>
                <div className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-extrabold ${
                  isOffer
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/80 dark:text-emerald-300 dark:border-emerald-800'
                    : isInflated
                      ? 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/80 dark:text-rose-300 dark:border-rose-800'
                      : 'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/80 dark:text-sky-300 dark:border-sky-800'
                }`}>
                  <span>{statusLabel}</span>
                  {onExplain && (
                    <button type="button" onClick={() => onExplain(product)} className="inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10" aria-label={`${t('Ver explicación de')} ${statusLabel}`} title={t('Ver explicación del análisis')}>
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className={hasHistoryReferences ? 'grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2' : 'pt-2'}>
              {hasHistoryReferences ? visiblePeriods.map((point, idx) => {
                const heightAvg = Math.max(20, Math.min(100, ((point.avgPrice || 0) / maxHistPrice) * 100));
                const heightMin = Math.max(20, Math.min(100, ((point.minPrice || 0) / maxHistPrice) * 100));
                return (
                  <div key={idx} className="flex min-w-0 flex-col items-center space-y-2 cursor-pointer" onClick={() => setSelectedPeriod(point)} title={t('Ver registros de este período')} role="button" tabIndex="0" onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') setSelectedPeriod(point); }}>
                    <div className="flex min-h-10 w-full flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-center text-xs font-extrabold leading-snug text-stone-800 dark:text-stone-100">
                      <span>{formatCurrency(point.avgPrice || point.minPrice)}</span>
                      {point.changePercent !== null && point.avgPrice > 0 && evolutionAvailable && (
                        <span className={`rounded-md px-2 py-1 text-[11px] font-black ${point.changePercent > 0 ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300' : point.changePercent < 0 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' : 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300'}`}>
                          {point.changePercent > 0 ? '+' : ''}{point.changePercent.toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <div className="w-full bg-stone-200 dark:bg-stone-800 h-28 rounded-xl flex items-end justify-center p-1 relative overflow-hidden group">
                      {point.avgPrice > 0 && <div style={{ height: `${heightAvg}%` }} className="w-full bg-sky-200 dark:bg-sky-950/80 rounded-lg absolute bottom-1 left-1 right-1" />}
                      {point.minPrice > 0 && <div style={{ height: `${heightMin}%` }} className="w-full bg-emerald-500 dark:bg-emerald-600 rounded-lg relative z-10 transition-all group-hover:bg-emerald-400" />}
                      <div className="pointer-events-none absolute inset-x-0 top-1 z-20 flex justify-center opacity-0 transition-opacity group-hover:opacity-100"><span className="rounded-md bg-emerald-700 px-2 py-1 text-[11px] font-black text-white shadow-md">{formatCurrency(point.minPrice)}</span></div>
                    </div>
                    <div className="text-center text-[10px] font-semibold text-stone-500 dark:text-stone-400">
                      {new Date(point.periodStart).toLocaleDateString(dateLocale)} - {new Date(point.periodEnd).toLocaleDateString(dateLocale)}
                    </div>
                  </div>
                );
              }) : (
                <div className="text-sm text-stone-500">{t('No hay referencias')}</div>
              )}
            </div>
            {hasHistoryReferences && (
              <div className="flex items-center justify-center gap-6 text-xs text-stone-500 dark:text-stone-400 pt-2 border-t border-stone-200/60 dark:border-stone-800">
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-emerald-500" /> <span>{t('Precio Mínimo Encontrado')}</span></div>
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-sky-200 dark:bg-sky-950" /> <span>{t('Precio Promedio General')}</span></div>
              </div>
            )}
          </div>
        </div>
      </div>
      {selectedPeriod && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-950/60 p-4" onClick={() => setSelectedPeriod(null)}>
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl dark:border-stone-700 dark:bg-stone-800" onClick={(event) => event.stopPropagation()}>
            <div className="mb-4 flex items-start justify-between gap-4"><div><h3 className="text-base font-bold text-stone-900 dark:text-white">{t('Registros del período')}</h3><p className="text-xs text-stone-500 dark:text-stone-400">{new Date(selectedPeriod.periodStart).toLocaleDateString(dateLocale)} - {new Date(selectedPeriod.periodEnd).toLocaleDateString(dateLocale)}</p></div><button type="button" onClick={() => setSelectedPeriod(null)} aria-label={t('Cerrar registros')} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-700"><X className="h-5 w-5" /></button></div>
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">{selectedPeriodRecords.map((record, index) => { const store = sortedStores.find((candidate) => String(candidate.id) === String(record.offerId)); return <div key={`${record.timestamp}-${index}`} className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 dark:border-stone-700 dark:bg-stone-900/70"><div className="flex min-w-0 items-center gap-2">{store?.image && <img src={store.image} alt="" className="h-7 w-7 shrink-0 rounded-lg bg-white object-contain" />}<div className="min-w-0"><span className="block truncate text-xs font-bold text-stone-700 dark:text-stone-200">{store?.supermarket || t('Supermercado')}</span><span className="block text-[11px] font-semibold text-stone-500 dark:text-stone-400">{new Date(record.timestamp).toLocaleDateString(dateLocale)}</span></div></div><span className="font-bold text-stone-900 dark:text-white">{formatCurrency(record.price)}</span><span className={`min-w-16 text-right text-xs font-bold ${record.isNewPrice ? 'text-sky-600 dark:text-sky-400' : record.changePercent > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{record.isNewPrice ? t('Nuevo precio') : `${record.changePercent > 0 ? '+' : ''}${record.changePercent.toFixed(1)}%`}</span></div> })}</div>
          </div>
        </div>
      )}
      {locationDialog && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-stone-950/60 p-4"
          onClick={closeLocationDialog}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="comparison-branch-addresses-title"
            className="w-full max-w-md overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-stone-700 dark:bg-stone-900"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4 border-b border-stone-200 p-4 dark:border-stone-700">
              <div className="min-w-0">
                <h3 id="comparison-branch-addresses-title" className="font-bold text-stone-900 dark:text-white">
                  {t('Direcciones de sucursales')}
                </h3>
                <div className="mt-1 flex min-w-0 items-center gap-2">
                  <SupermarketLogo
                    name={locationDialog.store.name}
                    image={locationDialog.store.image}
                    className="h-7 w-16"
                  />
                  <span className="truncate text-sm text-stone-500 dark:text-stone-400">
                    {locationDialog.city}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={closeLocationDialog}
                aria-label={t('Cerrar')}
                className="rounded-lg p-2 text-stone-500 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </header>
            <div className="max-h-[60vh] overflow-y-auto p-4">
              {locationDialog.loading ? (
                <p className="flex items-center gap-2 py-4 text-sm text-stone-600 dark:text-stone-300" role="status">
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {t('Cargando direcciones…')}
                </p>
              ) : locationDialog.error ? (
                <p className="py-3 text-sm text-rose-700 dark:text-rose-300" role="alert">{t(locationDialog.error)}</p>
              ) : locationDialog.addresses.length ? (
                <>
                  <ul className="space-y-2">
                    {locationDialog.addresses.map((address) => (
                      <li key={address}>
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${address}, ${locationDialog.store.name}, ${locationDialog.city}`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`${t('Ver ubicación en Maps')}: ${address}, ${locationDialog.city}`}
                          className="flex items-center justify-between gap-3 rounded-lg bg-stone-50 px-3 py-2.5 text-sm text-stone-800 transition-colors hover:bg-sky-50 hover:text-sky-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:bg-stone-800 dark:text-stone-100 dark:hover:bg-stone-700 dark:hover:text-sky-300"
                        >
                          <span>{address}</span>
                          <MapPin className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                        </a>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs text-stone-500 dark:text-stone-400">
                    {t('Las direcciones muestran sucursales del comercio; la disponibilidad del producto debe confirmarse en el local.')}
                  </p>
                </>
              ) : (
                <p className="py-3 text-sm text-stone-600 dark:text-stone-300" role="status">
                  {t('No hay direcciones registradas para este comercio en la ubicación seleccionada.')}
                </p>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
