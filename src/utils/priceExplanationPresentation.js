export function formatOptionalNumber(value, decimals = 1) {
  if (value === null || value === undefined || value === '') return 'No disponible'
  const number = Number(value)
  return Number.isFinite(number) ? number.toFixed(decimals) : 'No disponible'
}

export function formatOptionalPercentage(value) {
  const formatted = formatOptionalNumber(value)
  return formatted === 'No disponible' ? formatted : `${formatted}%`
}

export function getAnalysisLoadMessage(product, loadState) {
  if (loadState === 'error') {
    return 'No se pudo cargar el análisis de precios. Intenta nuevamente más tarde.'
  }
  if (product?.analysis) return null
  return 'No hay un análisis disponible para este producto.'
}

export function resolveSelectedAnalysisProduct(selectedProduct, products) {
  if (!selectedProduct) return null
  const hydratedProduct = (products || []).find(
    (product) => String(product.id) === String(selectedProduct.id),
  )
  if (!hydratedProduct) return selectedProduct
  return {
    ...selectedProduct,
    priceStatusPending: Boolean(hydratedProduct.priceStatusPending),
    analysis: hydratedProduct.analysis || selectedProduct.analysis || null,
    status: hydratedProduct.status || selectedProduct.status,
    priceHistory: hydratedProduct.analysis?.priceHistory?.length
      ? hydratedProduct.analysis.priceHistory
      : hydratedProduct.priceHistory?.length
        ? hydratedProduct.priceHistory
        : selectedProduct.priceHistory || [],
  }
}
