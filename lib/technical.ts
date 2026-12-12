import {
  ema,
  rsi,
  type Candle,
  type Divergence,
  type TechnicalResult,
  detectRsiDivergence,
  lastSwingLevels,
  longLevels,
  shortLevels,
  tfLabel,
  fmt,
  detectEmaPullback,
  detectEma50Pullback,
  findSwingPoints,
} from './technical-helpers'

export type { Candle, Divergence, TechnicalResult, StructureSignal, EmaPullbackSignal } from './technical-helpers'
export { ema, rsi }


/** S/R rejection: kamida 3 ta test, oldingi muvaffaqiyatli qaytish va hajm tasdig'i talab qilinadi. */
function detectPriceLevelRejection(candles: Candle[]): { type: 'BUY' | 'SELL'; index: number; price: number; level: number } | null {
  if (candles.length < 35) return null
  const last = candles[candles.length - 1]
  const history = candles.slice(0, -1)
  const swingCandles = history.slice(-90)
  const swings = findSwingPoints(swingCandles, 2, 2)
  if (!swings.length) return null
  const ranges = history.slice(-15).map((c, i, a) => {
    const prev = a[i - 1]
    return Math.max(c.high - c.low, prev ? Math.abs(c.high - prev.close) : 0, prev ? Math.abs(c.low - prev.close) : 0)
  })
  const atr = ranges.reduce((sum, value) => sum + value, 0) / Math.max(1, ranges.length)
  if (!Number.isFinite(atr) || atr <= 0) return null
  const tolerance = atr * 0.22
  const body = Math.max(Math.abs(last.close - last.open), atr * 0.04)
  const candleRange = Math.max(last.high - last.low, 0.00000001)
  const lowerWick = Math.min(last.open, last.close) - last.low
  const upperWick = last.high - Math.max(last.open, last.close)
  const index = candles.length - 1
  const avgVolume = history.slice(-20).reduce((sum, candle) => sum + Math.max(0, candle.volume || 0), 0) / Math.min(20, history.length)
  // Hozirgi qaytish shamida hajm so'nggi 20 yopilgan sham o'rtachasidan kamida 20% yuqori bo'lishi kerak.
  const volumeConfirmed = avgVolume > 0 && last.volume >= avgVolume * 1.2

  const levelsFor = (type: 'high' | 'low') => {
    const points = swings.filter(s => s.type === type)
    return points.map(point => {
      const level = point.price
      const cluster = points.filter(candidate => Math.abs(candidate.price - level) <= tolerance)
      const priorRejections = cluster.filter(candidate => {
        const candle = swingCandles[candidate.index]
        if (!candle) return false
        const candleBody = Math.max(Math.abs(candle.close - candle.open), atr * 0.04)
        const wick = type === 'low'
          ? Math.min(candle.open, candle.close) - candle.low
          : candle.high - Math.max(candle.open, candle.close)
        return type === 'low'
          ? candle.close > level && wick >= candleBody
          : candle.close < level && wick >= candleBody
      }).length
      return {
        level,
        touches: cluster.length,
        priorRejections,
        distance: Math.abs((type === 'low' ? last.low : last.high) - level),
      }
    }).filter(item => item.touches >= 3 && item.priorRejections >= 1 && item.distance <= tolerance * 1.5)
      .sort((a, b) => a.distance - b.distance)
  }
  const support = levelsFor('low')[0]
  if (volumeConfirmed && support && last.low <= support.level + tolerance && last.close > support.level &&
      lowerWick >= body * 1.25 && lowerWick / candleRange >= 0.35 &&
      (last.close - last.low) / candleRange >= 0.65) {
    return { type: 'BUY', index, price: last.low, level: support.level }
  }
  const resistance = levelsFor('high')[0]
  if (volumeConfirmed && resistance && last.high >= resistance.level - tolerance && last.close < resistance.level &&
      upperWick >= body * 1.25 && upperWick / candleRange >= 0.35 &&
      (last.high - last.close) / candleRange >= 0.65) {
    return { type: 'SELL', index, price: last.high, level: resistance.level }
  }
  return null
}

export function analyze(candles: Candle[], interval: string = '1h'): TechnicalResult {
  const closes = candles.map((c) => c.close)
  const last = closes.at(-1) ?? 0
  const e10 = ema(closes, 10)
  const e20 = ema(closes, 20)
  const e50 = ema(closes, 50)
  const r = rsi(closes)
  const previousRsi = closes.length > 1 ? rsi(closes.slice(0, -1)) : r
  // RSI 30/70 chegarasidan qaytish signali barcha timeframe'larda eng yuqori ustuvorlikka ega.
  const rsiExtremeReversal: 'BUY' | 'SELL' | null =
    previousRsi < 30 && r >= 30
      ? 'BUY'
      : previousRsi > 70 && r <= 70
        ? 'SELL'
        : null
  const macdLine = ema(closes, 12) - ema(closes, 26)
  const signal = ema(
    closes.map((_, i) => ema(closes.slice(0, i + 1), 12) - ema(closes.slice(0, i + 1), 26)),
    9
  )
  const hist = macdLine - signal

  const divergence = detectRsiDivergence(candles)

  const isBull = last > e20 && e20 > e50 && r >= 50 && hist >= 0
  const isBear = last < e20 && e20 < e50 && r < 50 && hist < 0
  const trend = isBull ? 'BULLISH' : isBear ? 'BEARISH' : 'NEUTRAL'

  let side: 'BUY' | 'SELL'
  let neutralTone: 'strong' | 'caution' | null = null

  const swing = lastSwingLevels(candles)

  // RSI 30/70 dan qaytish signali barcha trend va EMA holatlaridan ustun.
  if (rsiExtremeReversal) {
    side = rsiExtremeReversal
    neutralTone = 'caution'
  // RSI divergence faqat tahliliy ma'lumot; BUY/SELL yo'nalishini ustuvor o'zgartirmaydi.
  } else if (trend === 'NEUTRAL' && e20 < e50 && r > 50) {
    side = 'SELL'
    neutralTone = 'caution'
  } else if (trend === 'NEUTRAL' && e20 > e50 && r < 50) {
    side = 'BUY'
    neutralTone = 'caution'
  // Divergence natijasi qaytariladi, ammo signal tomonini belgilamaydi.
  } else if (trend === 'BEARISH') {
    side = 'SELL'
  } else if (trend === 'BULLISH') {
    side = 'BUY'
  } else {
    // NEUTRAL fallback — qattiq RSI 50 + EMA stack
    // BUY: EMA20 > EMA50 va RSI ≥ 50
    // SELL: EMA20 < EMA50 va RSI ≤ 50
    const emaBullStack = e20 > e50
    const emaBearStack = e20 < e50
    const rsiBuyOk = r >= 50
    const rsiSellOk = r <= 50

    if (swing && rsiBuyOk && last >= swing.low && emaBullStack) {
      side = 'BUY'
      neutralTone = 'caution'
    } else if (swing && rsiSellOk && last <= swing.high && emaBearStack) {
      side = 'SELL'
      neutralTone = 'caution'
    } else if (swing && last < swing.low && emaBearStack && rsiSellOk) {
      side = 'SELL'
      neutralTone = 'caution'
    } else if (swing && last > swing.high && emaBullStack && rsiBuyOk) {
      side = 'BUY'
      neutralTone = 'caution'
    } else if (rsiBuyOk && emaBullStack) {
      side = 'BUY'
      neutralTone = 'caution'
    } else if (rsiSellOk && emaBearStack) {
      side = 'SELL'
      neutralTone = 'caution'
    } else {
      // EMA stack bo'lsa, RSI bilan mos kelmasa ham EMA yo'nalishi ustuvor.
      // Faqat EMA20 va EMA50 teng bo'lsa RSI zaxira mezoni bo'ladi.
      side = emaBullStack ? 'BUY' : emaBearStack ? 'SELL' : r >= 50 ? 'BUY' : 'SELL'
      neutralTone = 'caution'
    }
  }

  const signalBlocked = (r < 30 && side === 'SELL') || (r > 70 && side === 'BUY')

  // Break+Retest struktura signallari o'chirilgan (BUY/SELL va grafik markerlar)
  const structureSignal = null

  // EMA pullback — grafik uchburchak. RSI 30/70 qaytish signali bo'lsa side'ni o'zgartirmaydi.
  const emaPullback = detectEmaPullback(candles)
  const ema50Pullback = detectEma50Pullback(candles)
  const priceLevelRejection = detectPriceLevelRejection(candles)
  if (!rsiExtremeReversal && emaPullback && emaPullback.index >= candles.length - 6) {
    if (trend === 'BULLISH' && emaPullback.type === 'BUY') {
      side = 'BUY'
    } else if (trend === 'BEARISH' && emaPullback.type === 'SELL') {
      side = 'SELL'
    } else if (trend === 'NEUTRAL') {
      if (e20 > e50 && r >= 50 && emaPullback.type === 'BUY') {
        side = 'BUY'
        neutralTone = 'strong'
      } else if (e20 < e50 && r <= 50 && emaPullback.type === 'SELL') {
        side = 'SELL'
        neutralTone = 'strong'
      }
    }
  }

  const sr =
    side === 'SELL'
      ? shortLevels(candles, last, interval)
      : longLevels(candles, last, interval)
  const { support, resistance, invalidation, entryLow, entryHigh, tp } = sr

  const deepSupport = support.length
    ? Math.min(...support)
    : side === 'SELL'
      ? tp[2]
      : Math.min(invalidation, last * 0.97)

  const tf = tfLabel(interval)
  const ema50PullbackRecent =
    ema50Pullback && ema50Pullback.index >= candles.length - 6 ? ema50Pullback : null
  const pullbackRecent =
    emaPullback &&
    emaPullback.index >= candles.length - 6 &&
    !(ema50PullbackRecent && Math.abs(emaPullback.index - ema50PullbackRecent.index) <= 1)
      ? emaPullback
      : null

  let bullish: string
  let bearish: string
  let summary: string

  if (side === 'SELL') {
    bullish =
      `Narx ${fmt(invalidation)} resistance zonasini qayta test qilib, EMA50 ustiga chiqsa, ` +
      `qisqa muddatli rebound ehtimoli oshadi va SELL signal bekor bo'lishi mumkin.`
    bearish =
      `Narx EMA50 ostida qolsa va momentum salbiy bo'lsa, ` +
      `${fmt(tp[0])} → ${fmt(tp[1])} → ${fmt(tp[2])} zonalarga pasayish ssenariysi kuchayadi.`

    if (rsiExtremeReversal === 'SELL') {
      summary =
        `${tf} grafikda RSI avval 70 dan yuqoriga chiqib, haddan tashqari xarid qilingan (overbought) zonaga kirdi, so'ng 70 dan pastga qaytdi. Bu xarid bosimi susayib, sotuvchilar faollashishi mumkinligini bildiradi. Ehtiyotkor SELL signali. ` +
        `EMA20/EMA50 va umumiy trenddan qat'i nazar, riskni hisobga oling. `
    } else if (trend === 'BEARISH') {
      summary =
        `${tf} grafikda trend BEARISH: narx EMA20 ostida, EMA20 EMA50 dan pastda, RSI 50 dan past va MACD histogrammasi salbiy. ` +
        `Agar ${fmt(entryLow)}–${fmt(entryHigh)} kirish zonasi saqlanib qolsa, pasayish ehtimoli bor. ` +
        `Agar narx ${fmt(invalidation)} dan yuqorisida yopilsa, signal bekor bo'ladi.`
    } else {
      summary =
        `${tf} grafikda trend NEUTRAL: EMA20 ${e20 < e50 ? 'EMA50 dan pastda' : e20 > e50 ? 'EMA50 dan yuqorida' : 'EMA50 bilan teng'}, RSI ${r.toFixed(1)} va MACD histogrammasi ${hist < 0 ? 'salbiy' : 'ijobiy'}; joriy mezonlar SELL yo‘nalishini ko‘rsatmoqda. ` +
        `Agar ${fmt(entryLow)}–${fmt(entryHigh)} kirish zonasi saqlanib qolsa, pasayish ehtimoli bor. ` +
        `Agar narx ${fmt(invalidation)} dan yuqorisida yopilsa, signal bekor bo'ladi.`
    }
  } else {
    bullish =
      `Narx EMA50 ustida va momentum ijobiy bo'lsa, ` +
      `${fmt(tp[0])} → ${fmt(tp[1])} → ${fmt(tp[2])} gacha rebound/breakout ssenariysi kuzatiladi.`
    bearish =
      `Narx EMA50 ostida qolish va momentum susayishi ` +
      `${fmt(deepSupport)} support zonasini qayta test qilish xavfini oshiradi.`

    if (rsiExtremeReversal === 'BUY') {
      summary =
        `${tf} grafikda RSI avval 30 dan pastga tushib, haddan tashqari sotilgan (oversold) zonaga kirdi, so'ng 30 dan yuqoriga qaytdi. Bu sotuv bosimi susayib, xaridorlar faollashishi mumkinligini bildiradi. Ehtiyotkor BUY signali. ` +
        `EMA20/EMA50 va umumiy trenddan qat'i nazar, riskni hisobga oling. `
    } else if (trend === 'BULLISH') {
      summary =
        `${tf} grafikda trend BULLISH: narx EMA20 ustida, EMA20 EMA50 dan yuqorida, RSI 50 yoki undan baland va MACD histogrammasi ijobiy. ` +
        `Agar ${fmt(entryLow)}–${fmt(entryHigh)} kirish zonasi saqlanib qolsa, o'sish ehtimoli bor. ` +
        `Agar narx ${fmt(invalidation)} dan pastida yopilsa, signal bekor bo'ladi.`
    } else {
      summary =
        `${tf} grafikda trend NEUTRAL: EMA20 ${e20 > e50 ? 'EMA50 dan yuqorida' : e20 < e50 ? 'EMA50 dan pastda' : 'EMA50 bilan teng'}, RSI ${r.toFixed(1)} va MACD histogrammasi ${hist >= 0 ? 'ijobiy' : 'salbiy'}; joriy mezonlar BUY yo‘nalishini ko‘rsatmoqda. ` +
        `Agar ${fmt(entryLow)}–${fmt(entryHigh)} kirish zonasi saqlanib qolsa, o'sish ehtimoli bor. ` +
        `Agar narx ${fmt(invalidation)} dan pastida yopilsa, signal bekor bo'ladi.`
    }
  }

  if (priceLevelRejection && priceLevelRejection.type === side) {
    summary += ` Narx ${fmt(priceLevelRejection.level)} ${side === 'BUY' ? 'support' : 'resistance'} darajasidan qaytdi: yopilgan shamda ${side === 'BUY' ? 'uzun pastki soya va daraja ustida yopilish' : 'uzun yuqori soya va daraja ostida yopilish'} tasdiqlandi. Narx darajasidan qaytish signali.`
  }

  // Pullback sababi mavjud asosiy xulosa bilan bitta matnga birlashtiriladi.
  if (!rsiExtremeReversal) {
    const activePullback = ema50PullbackRecent ?? pullbackRecent;
    if (activePullback && activePullback.type === side) {
      summary += ` EMA${activePullback.emaPeriod} Pullback ham tasdiqlandi: narx EMA${activePullback.emaPeriod} chizig‘iga tegib, undan ${side === 'BUY' ? 'yuqoriga qaytib yopildi (pastki soya reboundni ko‘rsatdi)' : 'pastga qaytib yopildi (yuqori soya rad etilishni ko‘rsatdi)'}. Bu ${side === 'BUY' ? 'xaridorlar' : 'sotuvchilar'} faollashganini ko‘rsatadi.`;
    }
  }

  return {
    ema10: e10,
    ema20: e20,
    ema50: e50,
    rsi: r,
    macd: macdLine,
    signal,
    histogram: hist,
    trend,
    side,
    signalTone: neutralTone,
    signalBlocked,
    rsiExtremeReversal,
    support,
    resistance,
    entryLow,
    entryHigh,
    invalidation,
    tp,
    bullish,
    bearish,
    summary,
    divergence,
    structureSignal,
    emaPullback: pullbackRecent,
    ema50Pullback: ema50PullbackRecent,
    priceLevelRejection,
  }
}
