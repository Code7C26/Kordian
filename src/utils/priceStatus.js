const CATEGORY_INFLATION_RATES = [
  { matches: ['salud', 'medicamento', 'medicamentos'], rate: 8.2 },
  { matches: ['alimento', 'bebida'], rate: 5.4 },
  { matches: ['vivienda', 'electricidad', 'combustible'], rate: 9.7 },
  { matches: ['restaurante', 'hotel'], rate: 6.1 },
]

export const PRICE_CLASSIFICATION_CONFIG = {
  minimumData: {
    supermarketsForMarket: 2,
    historyPointsForTrend: 2,
    historyDaysForTrend: 14,
    historyPointsForStrongTrend: 3,
    historyDaysForStrongTrend: 30,
    comparablesForStrongReference: 3,
  },
  offerThreshold: -5,
  normalMarketUpper: 5,
  atypicalMarketUpper: 5,
  abruptIncrease: 10,
  inflationDeviation: 5,
  strongInflationDeviation: 10,
  comparableDeviation: 5,
  isolatedIncrease: 1,
  anomalyScoreThreshold: 60,
  atypicalScoreThreshold: 15,
  offerScoreThreshold: 45,
  weights: {
    marketHigh: 2,
    historyHigh: 2,
    inflationDeviation: 2,
    comparableDeviation: 2,
    abruptIncrease: 3,
    isolatedIncrease: 2,
    marketLow: 2,
    historyLow: 2,
    verifiedPromotion: 4,
    generalizedIncreasePenalty: 2,
  },
}

export function calculateInflationForDays(annualizedThreeMonthRate, days) {
  if (!annualizedThreeMonthRate || !days || days <= 0) return 0
  return (Math.pow(1 + annualizedThreeMonthRate / 100, days / 90) - 1) * 100
}

export function getCategoryInflationRate(categoryName = '') {
  const normalizedCategory = String(categoryName).toLowerCase()
  return CATEGORY_INFLATION_RATES.find(({ matches }) => matches.some((match) => normalizedCategory.includes(match)))?.rate || 6.8
}

export function calculateMedian(values = []) {
  const sortedValues = values.filter((value) => Number.isFinite(value) && value > 0).sort((first, second) => first - second)
  if (!sortedValues.length) return 0
  const middle = Math.floor(sortedValues.length / 2)
  return sortedValues.length % 2
    ? sortedValues[middle]
    : (sortedValues[middle - 1] + sortedValues[middle]) / 2
}

export function calculatePriceStatus({
  currentPrice,
  marketAverage,
  historicalAverage = 0,
  inflationRate = 0,
  recentDifference = null,
  peerDifference = null,
  dataPoints = 0,
  analysis = null,
  supermarketCount = 0,
  comparableCount = 0,
  verifiedOffer = false,
}) {
  if (!currentPrice || !marketAverage) {
    return {
      status: 'PRECIO_NORMAL',
      marketDifference: 0,
      historicalDifference: null,
      historicalReference: 0,
      score: 0,
      anomalyScore: 0,
      offerScore: 0,
      confidencePercentage: 0,
      confidence: 'baja',
      reasons: [],
      dataQuality: {
        supermarkets: supermarketCount,
        historyPoints: analysis?.dataQuality?.historyPoints ?? dataPoints,
        historyDays: analysis?.periodDays || 0,
        comparables: comparableCount,
        quality: 'baja',
        requirements: PRICE_CLASSIFICATION_CONFIG.minimumData,
      },
    };
  }

  const marketDifference = ((currentPrice - marketAverage) / marketAverage) * 100;
  const analysisPeriodDays = Number(analysis?.periodDays) || 0
  const reportedInflationVariation = analysis?.inflationVariation
  const historicalInflationVariation = reportedInflationVariation !== null
    && reportedInflationVariation !== undefined
    && Number.isFinite(Number(reportedInflationVariation))
    ? Number(reportedInflationVariation)
    : calculateInflationForDays(inflationRate, analysisPeriodDays)
  const historicalReference = historicalAverage
    ? historicalAverage * (1 + historicalInflationVariation / 100)
    : 0;
  const historicalDifference = historicalReference
    ? ((currentPrice - historicalReference) / historicalReference) * 100
    : null;
  const historyPoints = Number(analysis?.dataQuality?.historyPoints ?? dataPoints) || 0;
  const historyDays = Number(analysis?.periodDays) || 0;
  const hasHistoryReference = historyPoints >= 1;
  const hasMarketSample = Number(supermarketCount) >= PRICE_CLASSIFICATION_CONFIG.minimumData.supermarketsForMarket;
  const hasHistorySample = historyPoints >= PRICE_CLASSIFICATION_CONFIG.minimumData.historyPointsForTrend
    && historyDays >= PRICE_CLASSIFICATION_CONFIG.minimumData.historyDaysForTrend;
  const hasStrongHistorySample = historyPoints >= PRICE_CLASSIFICATION_CONFIG.minimumData.historyPointsForStrongTrend
    && historyDays >= PRICE_CLASSIFICATION_CONFIG.minimumData.historyDaysForStrongTrend;
  const hasComparableSample = Number(comparableCount) >= PRICE_CLASSIFICATION_CONFIG.minimumData.comparablesForStrongReference;
  const hasVerifiedOffer = Boolean(verifiedOffer && hasHistoryReference);
  const comparableDifference = peerDifference ?? analysis?.comparableDeviation ?? null;
  const signals = []
  const riskSignalSources = new Set()
  let anomalyRawScore = 0
  let offerRawScore = 0
  const addSignal = (id, label, score, direction = 'risk', source = id) => {
    signals.push({ id, label, score, direction })
    if (direction === 'offer') offerRawScore += score
    else if (direction === 'risk') {
      anomalyRawScore += score
      riskSignalSources.add(source)
    }
  }

  if (hasMarketSample && marketDifference <= PRICE_CLASSIFICATION_CONFIG.offerThreshold) addSignal('market_low', 'por debajo del mercado', PRICE_CLASSIFICATION_CONFIG.weights.marketLow, 'offer', 'market')
  if (hasHistoryReference && historicalDifference != null && historicalDifference <= PRICE_CLASSIFICATION_CONFIG.offerThreshold) addSignal('history_low', 'por debajo del historial ajustado', PRICE_CLASSIFICATION_CONFIG.weights.historyLow, 'offer', 'history')
  if (hasMarketSample && marketDifference > PRICE_CLASSIFICATION_CONFIG.atypicalMarketUpper) addSignal('market_high', 'por encima del mercado', PRICE_CLASSIFICATION_CONFIG.weights.marketHigh, 'risk', 'market')
  if (hasHistorySample && historicalDifference != null && historicalDifference > PRICE_CLASSIFICATION_CONFIG.inflationDeviation) addSignal('history_high', 'por encima del historial ajustado', PRICE_CLASSIFICATION_CONFIG.weights.historyHigh, 'risk', 'history')
  if (hasHistorySample && analysis?.inflationDeviation > PRICE_CLASSIFICATION_CONFIG.inflationDeviation) addSignal('inflation_deviation', 'supera la inflación esperada', PRICE_CLASSIFICATION_CONFIG.weights.inflationDeviation, 'risk', 'history')
  if (hasComparableSample && comparableDifference > PRICE_CLASSIFICATION_CONFIG.comparableDeviation) addSignal('peer_high', 'supera a productos comparables', PRICE_CLASSIFICATION_CONFIG.weights.comparableDeviation, 'risk', 'comparables')
  if (hasComparableSample && comparableDifference != null && comparableDifference <= PRICE_CLASSIFICATION_CONFIG.offerThreshold) addSignal('peer_low', 'por debajo de productos comparables', PRICE_CLASSIFICATION_CONFIG.weights.comparableDeviation, 'offer', 'comparables')
  if ((recentDifference ?? analysis?.recentVariation ?? 0) > PRICE_CLASSIFICATION_CONFIG.abruptIncrease && (analysis?.recentPeriodDays || 999) <= 30) addSignal('abrupt_increase', 'aumento abrupto reciente', PRICE_CLASSIFICATION_CONFIG.weights.abruptIncrease, 'risk', 'recent')
  if (analysis?.supermarkets?.isolated) addSignal('isolated_increase', 'aumento aislado de un supermercado', PRICE_CLASSIFICATION_CONFIG.weights.isolatedIncrease, 'risk', 'recent')
  if (analysis?.supermarkets?.generalized) addSignal('generalized_increase', 'aumento compartido por varios supermercados', -PRICE_CLASSIFICATION_CONFIG.weights.generalizedIncreasePenalty, 'mitigating')
  if (hasVerifiedOffer) addSignal('verified_promotion', 'descuento vigente en la tienda de origen', PRICE_CLASSIFICATION_CONFIG.weights.verifiedPromotion, 'offer', 'promotion')

  const maximumRiskScore = Object.entries(PRICE_CLASSIFICATION_CONFIG.weights)
    .filter(([key]) => !['marketLow', 'historyLow', 'verifiedPromotion', 'generalizedIncreasePenalty'].includes(key))
    .reduce((total, [, weight]) => total + weight, 0)
  const maximumOfferScore = PRICE_CLASSIFICATION_CONFIG.weights.marketLow
    + PRICE_CLASSIFICATION_CONFIG.weights.historyLow
    + PRICE_CLASSIFICATION_CONFIG.weights.verifiedPromotion
  const riskScore = Math.max(0, anomalyRawScore - signals.filter((signal) => signal.direction === 'mitigating').reduce((total, signal) => total + Math.abs(signal.score), 0))
  const anomalyScore = Math.min(100, Math.round((riskScore / maximumRiskScore) * 100))
  const offerScore = Math.min(100, Math.round((offerRawScore / maximumOfferScore) * 100))
  const evidenceCount = Number(hasMarketSample)
    + Number(hasHistorySample)
    + Number(hasComparableSample && comparableDifference !== null)
    + Number(hasVerifiedOffer)
  const offerEvidenceCount = Number(hasMarketSample)
    + Number(hasHistoryReference)
    + Number(hasComparableSample && comparableDifference !== null)
    + Number(hasVerifiedOffer)
  const sourceCount = Math.min(4, evidenceCount)
  const qualityFactors = [
    hasMarketSample,
    hasHistorySample,
    hasComparableSample,
    evidenceCount >= 2,
    hasStrongHistorySample,
    hasVerifiedOffer,
  ]
  const qualityScore = qualityFactors.filter(Boolean).length
  const rawConfidencePercentage = hasVerifiedOffer
    ? 90
    : Math.round(20 + (sourceCount * 12) + (Math.min(evidenceCount, 6) * 6) + (qualityScore * 8))
  const confidenceCeiling = hasVerifiedOffer
    ? 98
    : hasMarketSample && hasHistorySample
      ? 98
      : hasComparableSample || hasMarketSample || hasHistorySample
        ? 74
        : 38
  const confidencePercentage = Math.min(confidenceCeiling, rawConfidencePercentage)
  const confidence = hasVerifiedOffer
    ? 'alta'
    : !hasMarketSample && !hasHistorySample && !hasComparableSample
      ? 'baja'
    : confidencePercentage >= 75
      ? 'alta'
      : confidencePercentage >= 50
        ? 'media'
        : 'baja';
  const result = (status) => ({
    status,
    marketDifference,
    historicalDifference,
    historicalReference,
    recentDifference,
    peerDifference,
    score: anomalyScore,
    anomalyScore,
    offerScore,
    signals,
    evidenceCount,
    confidencePercentage,
    dataQuality: {
      supermarkets: supermarketCount,
      historyPoints: analysis?.dataQuality?.historyPoints ?? dataPoints,
      historyDays: analysis?.periodDays || 0,
      comparables: comparableCount,
      quality: hasVerifiedOffer || qualityScore >= 3
        ? 'alta'
        : qualityScore >= 2
          ? 'media'
          : 'baja',
      requirements: PRICE_CLASSIFICATION_CONFIG.minimumData,
    },
    confidence,
    reasons: signals.map((signal) => signal.label),
  });

  const strongHistoricalDiscount = hasHistoryReference
    && historicalDifference !== null
    && historicalDifference <= PRICE_CLASSIFICATION_CONFIG.offerThreshold
    && offerScore > anomalyScore
    && confidencePercentage >= 50

  if (hasHistoryReference && (hasVerifiedOffer || strongHistoricalDiscount || (offerScore >= PRICE_CLASSIFICATION_CONFIG.offerScoreThreshold
    && offerScore > anomalyScore
    && offerEvidenceCount >= 2))) {
    return result('OFERTA');
  }

  const riskSignalCount = signals.filter((signal) => signal.direction === 'risk').length
  if (anomalyScore >= PRICE_CLASSIFICATION_CONFIG.anomalyScoreThreshold
    && riskSignalCount >= 2
    && riskSignalSources.size >= 2
    && evidenceCount >= 2
    && confidencePercentage >= 60) {
    return result('INFLADO');
  }

  if (anomalyScore >= PRICE_CLASSIFICATION_CONFIG.atypicalScoreThreshold
    && riskSignalCount >= 2
    && riskSignalSources.size >= 2
    && evidenceCount >= 2
    && confidencePercentage >= 50) {
    return result('INFLADO');
  }

  if (hasStrongHistorySample
    && analysis?.inflationDeviation > PRICE_CLASSIFICATION_CONFIG.strongInflationDeviation
    && anomalyScore >= PRICE_CLASSIFICATION_CONFIG.atypicalScoreThreshold) {
    return result('INFLADO');
  }

  return result('PRECIO_NORMAL');
}
