import { NextRequest, NextResponse } from 'next/server'
import { analyze, Candle } from '@/lib/technical'
import { longLevels, shortLevels, fmt, detectEmaPullback, detectEma50Pullback } from '@/lib/technical-helpers'
import { detectEmaTrendCross } from '@/lib/ema-pullback'

const ALIASES: Record<string, string> = {
  BTC: 'BTC', ETH: 'ETH', LTC: 'LTC', SOL: 'SOL', BNB: 'BNB', NEAR: 'NEAR', GRAM: 'GRAM', SUI: 'SUI', APT: 'APT', ATOM: 'ATOM', XAUT: 'XAUT', XRP: 'XRP', XLM: 'XLM', TRX: 'TRX', HYPE: 'HYPE', BCH: 'BCH', ZEC: 'ZEC', LINK: 'LINK', AVAX: 'AVAX', ONDO: 'ONDO', WLD: 'WLD',
}

/** Grafik uchun: H1/H4/D1/W1. Telegram signallar faqat H1/H4/D1. */
const ALLOWED_INTERVALS = ['1h', '4h', '1d', '1w'] as const
type AllowedInterval = (typeof ALLOWED_INTERVALS)[number]
const TELEGRAM_INTERVALS = new Set(['1h', '4h', '1d'])

function intervalConfig(interval: string) {
  if (interval === '1w') return '7d'
  if (interval === '1d') return '1d'
  if (interval === '4h') return '4h'
  return '1h'
}

async function fetchGate(symbol: string, interval: string): Promise<Candle[]> {
  const base = ALIASES[symbol] || symbol
  const pair = `${base}_USDT`
  const gateInterval = intervalConfig(interval)
  const limit = 150
  const minCandles = interval === '1w' ? 40 : 60
  const url = `https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${encodeURIComponent(pair)}&interval=${gateInterval}&limit=${limit}`
  const res = await fetch(url, {
    cache: 'no-store',
    headers: { Accept: 'application/json', 'User-Agent': 'Crypto-AI-Analyst/1.0' },
  })
  if (!res.ok) throw new Error(`Gate ${res.status}`)
  const data = await res.json()
  if (!Array.isArray(data) || data.length < minCandles) throw new Error('Gate insufficient candles')

  return data
    .map((k: string[]) => ({
      time: +k[0] * 1000,
      volume: +k[1],
      close: +k[2],
      high: +k[3],
      low: +k[4],
      open: +k[5],
    }))
    .sort((a, b) => a.time - b.time)
}

async function fetchMarketData(symbol: string, interval: string) {
  return { candles: await fetchGate(symbol, interval), provider: 'Gate.io' }
}

/**
 * Yumshoq D1 → W1: faqat W1 trend NEUTRAL bo'lganda D1 EMA yo'nalishiga moslash.
 * Side o'zgaganda xulosa matni ham yangi yo'nalishga mos yoziladi.
 */
async function applyD1EmaToW1IfNeutral(
  symbol: string,
  w1Candles: Candle[],
  w1Result: ReturnType<typeof analyze>
): Promise<ReturnType<typeof analyze>> {
  if (w1Result.trend !== 'NEUTRAL') return w1Result

  try {
    const d1Candles = await fetchGate(symbol, '1d')
    if (d1Candles.length < 60) return w1Result

    const closedD1Candles = d1Candles.length > 1 ? d1Candles.slice(0, -1) : d1Candles
    if (closedD1Candles.length < 60) return w1Result
    const d1 = analyze(closedD1Candles, '1d')
    const d1Bull = d1.ema20 > d1.ema50
    const d1Bear = d1.ema20 < d1.ema50
    if (!d1Bull && !d1Bear) return w1Result

    const newSide: 'BUY' | 'SELL' = d1Bull ? 'BUY' : 'SELL'
    if (newSide === w1Result.side) return w1Result

    const last = w1Candles.at(-1)?.close ?? 0
    const levels =
      newSide === 'SELL'
        ? shortLevels(w1Candles, last, '1w')
        : longLevels(w1Candles, last, '1w')

    const { entryLow, entryHigh, invalidation, tp, support, resistance } = levels
    const deepSupport = support.length
      ? Math.min(...support)
      : newSide === 'SELL'
        ? tp[2]
        : Math.min(invalidation, last * 0.97)

    let bullish: string
    let bearish: string
    let summary: string

    if (newSide === 'SELL') {
      bullish =
        `Narx ${fmt(invalidation)} resistance zonasini qayta test qilib, EMA50 ustiga chiqsa, ` +
        `qisqa muddatli rebound ehtimoli oshadi va SELL signal bekor bo'lishi mumkin.`
      bearish =
        `Narx EMA50 ostida qolsa va momentum salbiy bo'lsa, ` +
        `${fmt(tp[0])} → ${fmt(tp[1])} → ${fmt(tp[2])} zonalarga pasayish ssenariysi kuchayadi.`
      summary =
        `W1 grafikda trend NEUTRAL, biroq D1 EMA yo'nalishi bearish. ` +
        `Agar ${fmt(entryLow)}–${fmt(entryHigh)} kirish zonasi saqlanib qolsa, pasayish ehtimoli bor. ` +
        `Agar narx ${fmt(invalidation)} dan yuqorisida yopilsa, signal bekor bo'ladi.`
    } else {
      bullish =
        `Narx EMA50 ustida va momentum ijobiy bo'lsa, ` +
        `${fmt(tp[0])} → ${fmt(tp[1])} → ${fmt(tp[2])} gacha rebound/breakout ssenariysi kuzatiladi.`
      bearish =
        `Narx EMA50 ostida qolish va momentum susayishi ` +
        `${fmt(deepSupport)} support zonasini qayta test qilish xavfini oshiradi.`
      summary =
        `W1 grafikda trend NEUTRAL, biroq D1 EMA yo'nalishi bullish. ` +
        `Agar ${fmt(entryLow)}–${fmt(entryHigh)} kirish zonasi saqlanib qolsa, o'sish ehtimoli bor. ` +
        `Agar narx ${fmt(invalidation)} dan pastida yopilsa, signal bekor bo'ladi.`
    }

    return {
      ...w1Result,
      side: newSide,
      signalTone: 'caution',
      entryLow,
      entryHigh,
      invalidation,
      tp,
      support,
      resistance,
      bullish,
      bearish,
      summary,
    }
  } catch (e) {
    console.error('D1 EMA → W1 neutral sync failed:', e)
    return w1Result
  }
}

/**
 * D1/W1 grafik signali H4 ning yopilgan shamlar asosidagi yakuniy yo'nalishiga moslanadi.
 * ASOSIY XULOSA (summary) matni ataylab o'zgartirilmaydi.
 */
async function alignHigherTimeframeToH4(
  symbol: string,
  interval: '1d' | '1w',
  candles: Candle[],
  result: ReturnType<typeof analyze>
): Promise<ReturnType<typeof analyze>> {
  const h4Raw = await fetchGate(symbol, '4h')
  const h4Candles = h4Raw.length > 1 ? h4Raw.slice(0, -1) : h4Raw
  if (h4Candles.length < 60 || candles.length < 60) return result

  const h4 = analyze(h4Candles, '4h')
  const alignedSide: 'BUY' | 'SELL' = h4.side
  if (result.rsiExtremeReversal && result.side !== alignedSide) {
    return { ...result, signalBlocked: true }
  }
  if (result.side === alignedSide) return result

  const lastPrice = candles.at(-1)?.close ?? 0
  const levels = alignedSide === 'SELL'
    ? shortLevels(candles, lastPrice, interval)
    : longLevels(candles, lastPrice, interval)

  return {
    ...result,
    side: alignedSide,
    signalTone: 'caution',
    entryLow: levels.entryLow,
    entryHigh: levels.entryHigh,
    invalidation: levels.invalidation,
    tp: levels.tp,
    support: levels.support,
    resistance: levels.resistance,
    bullish: alignedSide === 'BUY'
      ? `Narx ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasini saqlasa, ${fmt(levels.tp[0])} → ${fmt(levels.tp[1])} → ${fmt(levels.tp[2])} tomon o'sish ssenariysi kuzatiladi.`
      : result.bullish,
    bearish: alignedSide === 'SELL'
      ? `Narx ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasini saqlasa, ${fmt(levels.tp[0])} → ${fmt(levels.tp[1])} → ${fmt(levels.tp[2])} tomon pasayish ssenariysi kuzatiladi.`
      : result.bearish,
    // summary / ASOSIY XULOSA avvalgi matnida qoladi.
  }
}

/**
 * Telegram signal.
 * Signal kandidatlarini tayyorlaydi. Telegramga yuborish signal-scanner tomonidan
 * har bir coin uchun faqat bitta timeframe tanlangandan keyin bajariladi.
 */
async function notifyTelegramForNewSignal(
  symbol: string,
  interval: string,
  candles: Candle[]
): Promise<{
  tracked: boolean
  telegram: boolean
  reason?: string
  signal?: {
    side: 'BUY' | 'SELL'
    symbol: string
    timeframe: 'H1' | 'H4' | 'D1'
    entryLow: number
    entryHigh: number
    tp: number[]
    sl: number
    trend?: string
    rsi?: number
    eventId?: string
    eventType?: 'EMA20_PULLBACK' | 'EMA50_PULLBACK' | 'SR_REJECTION' | 'EMA_TREND_CROSS' | 'EMA_TREND_CROSS'
  }
}> {
  if (!TELEGRAM_INTERVALS.has(interval)) return { tracked: false, telegram: false, reason: 'interval' }
  if (!candles.length) return { tracked: false, telegram: false, reason: 'no-candles' }

  const closedCandles = candles.length > 1 ? candles.slice(0, -1) : candles
  if (closedCandles.length < 60) return { tracked: false, telegram: false, reason: 'few-candles' }

  const current = analyze(closedCandles, interval)
  let signalSide: 'BUY' | 'SELL' = current.side
  let signalLevels = {
    entryLow: current.entryLow,
    entryHigh: current.entryHigh,
    tp: current.tp,
    invalidation: current.invalidation,
  }
  const previousCandles = closedCandles.slice(0, -1)
  if (previousCandles.length < 60) return { tracked: false, telegram: false, reason: 'few-prev' }

  const previous = analyze(previousCandles, interval)
  const h1TrendCross = interval === '1h' ? detectEmaTrendCross(closedCandles) : null
  if (current.signalBlocked && !h1TrendCross) return { tracked: false, telegram: false, reason: 'rsi-extreme-direction-blocked' }

  // H1 va D1 signal yo'nalishini H4 ning yopilgan shamlar asosidagi yakuniy tomoni belgilaydi.
  // TF o'z signal hodisasini aniqlaydi, ammo yuboriladigan yo'nalish va darajalar H4 bilan moslanadi.
  if ((interval === '1h' || interval === '1d') && !h1TrendCross) {
    const h4CandlesRaw = await fetchGate(symbol, '4h')
    const h4Candles = h4CandlesRaw.length > 1 ? h4CandlesRaw.slice(0, -1) : h4CandlesRaw
    if (h4Candles.length < 60) {
      return { tracked: false, telegram: false, reason: 'h4-filter-insufficient-data' }
    }

    const h4 = analyze(h4Candles, '4h')
    if (current.signalBlocked) return { tracked: false, telegram: false, reason: 'rsi-extreme-direction-blocked' }
    if (current.rsiExtremeReversal && current.side !== h4.side) {
      return { tracked: false, telegram: false, reason: 'rsi-reversal-conflicts-with-h4' }
    }
    signalSide = h4.side
    const lastPrice = closedCandles.at(-1)?.close ?? 0
    const alignedLevels = signalSide === 'SELL'
      ? shortLevels(closedCandles, lastPrice, interval)
      : longLevels(closedCandles, lastPrice, interval)
    signalLevels = {
      entryLow: alignedLevels.entryLow,
      entryHigh: alignedLevels.entryHigh,
      tp: alignedLevels.tp,
      invalidation: alignedLevels.invalidation,
    }
  }

  // Har bir Telegram timeframe'da EMA20 pullback hodisasi tekshiriladi.
  // Signal faqat H4 ning yopilgan shamlar asosidagi yakuniy yo'nalishiga mos bo'lsa qabul qilinadi.
  let h4Direction: 'BUY' | 'SELL' = h1TrendCross?.type ?? current.side
  if (!h1TrendCross) {
    const h4RawForPullback = interval === '4h' ? closedCandles : await fetchGate(symbol, '4h')
    // H4 uchun closedCandles allaqachon oxirgi yopilmagan shamdan tozalangan.
    const h4ClosedForPullback = interval === '4h'
      ? closedCandles
      : h4RawForPullback.length > 1
        ? h4RawForPullback.slice(0, -1)
        : h4RawForPullback
    if (h4ClosedForPullback.length < 60) {
      return { tracked: false, telegram: false, reason: 'h4-filter-insufficient-data' }
    }
    h4Direction = analyze(h4ClosedForPullback, '4h').side
  }
  const pullback20 = h1TrendCross ? null : detectEmaPullback(closedCandles, { lookback: 2, cooldown: 0 })
  const pullback50 = h1TrendCross ? null : detectEma50Pullback(closedCandles, { lookback: 2, cooldown: 0 })
  const latestClosedIndex = closedCandles.length - 1
  const validPullbacks = [pullback20, pullback50].filter((event) =>
    event &&
    event.index >= latestClosedIndex - 1 &&
    event.index <= latestClosedIndex &&
    event.type === h4Direction
  )
  // EMA20 va EMA50 bir shamda yoki yonma-yon (1 sham farq bilan) chiqsa EMA50 ustuvor.
  const timeframePullback = validPullbacks.length
    ? validPullbacks.sort((a, b) =>
        Number(b!.emaPeriod === 50) - Number(a!.emaPeriod === 50) ||
        b!.index - a!.index
      )[0]!
    : null
  const priceLevelRejection = !h1TrendCross && current.priceLevelRejection?.type === h4Direction ? current.priceLevelRejection : null
  const isPriceLevelRejectionEvent = Boolean(priceLevelRejection)
  const isEmaPullbackEvent = Boolean(timeframePullback)

  if (!h1TrendCross && !isEmaPullbackEvent && !isPriceLevelRejectionEvent && current.side === previous.side) {
    return { tracked: false, telegram: false, reason: 'same-side' }
  }

  if (h1TrendCross) {
    signalSide = h1TrendCross.type
    const lastPrice = closedCandles.at(-1)?.close ?? 0
    const crossLevels = signalSide === 'SELL' ? shortLevels(closedCandles, lastPrice, interval) : longLevels(closedCandles, lastPrice, interval)
    signalLevels = { entryLow: crossLevels.entryLow, entryHigh: crossLevels.entryHigh, tp: crossLevels.tp, invalidation: crossLevels.invalidation }
  } else if (isPriceLevelRejectionEvent && priceLevelRejection) {
    signalSide = h4Direction
    const lastPrice = closedCandles.at(-1)?.close ?? 0
    const rejectionLevels = signalSide === 'SELL' ? shortLevels(closedCandles, lastPrice, interval) : longLevels(closedCandles, lastPrice, interval)
    signalLevels = { entryLow: rejectionLevels.entryLow, entryHigh: rejectionLevels.entryHigh, tp: rejectionLevels.tp, invalidation: rejectionLevels.invalidation }
  } else if (isEmaPullbackEvent && timeframePullback) {
    signalSide = h4Direction
    const lastPrice = closedCandles.at(-1)?.close ?? 0
    const pullbackLevels = signalSide === 'SELL'
      ? shortLevels(closedCandles, lastPrice, interval)
      : longLevels(closedCandles, lastPrice, interval)
    signalLevels = {
      entryLow: pullbackLevels.entryLow,
      entryHigh: pullbackLevels.entryHigh,
      tp: pullbackLevels.tp,
      invalidation: pullbackLevels.invalidation,
    }
  }

  const timeframe = (interval === '1h' ? 'H1' : interval === '4h' ? 'H4' : 'D1') as 'H1' | 'H4' | 'D1'

  const signal = {
    side: signalSide,
    symbol,
    timeframe,
    entryLow: signalLevels.entryLow,
    entryHigh: signalLevels.entryHigh,
    tp: [signalLevels.tp[0], signalLevels.tp[1], signalLevels.tp[2]],
    sl: signalLevels.invalidation,
    trend: current.trend,
    rsi: current.rsi,
    ...(h1TrendCross ? {
      eventId: `${symbol.toUpperCase()}:H1:EMA_TREND_CROSS:${signalSide}:${closedCandles[h1TrendCross.index]?.time ?? 0}`,
      eventType: 'EMA_TREND_CROSS' as const,
    } : isPriceLevelRejectionEvent && priceLevelRejection ? {
      eventId: `${symbol.toUpperCase()}:${interval}:SR:${signalSide}:${closedCandles[priceLevelRejection.index]?.time ?? 0}:${priceLevelRejection.level.toPrecision(10)}`,
      eventType: 'SR_REJECTION' as const,
    } : isEmaPullbackEvent && timeframePullback ? {
      eventId: `${symbol.toUpperCase()}:${interval}:EMA${timeframePullback.emaPeriod}:${signalSide}:${closedCandles[timeframePullback.index]?.time ?? 0}`,
      eventType: timeframePullback.emaPeriod === 50 ? 'EMA50_PULLBACK' as const : 'EMA20_PULLBACK' as const,
    } : {}),
  }

  // Jo'natishni scanner markazlashgan holda boshqaradi: bir coin uchun
  // H1/H4/D1 orasidan faqat bitta kandidat yuboriladi.
  return { tracked: false, telegram: false, reason: 'candidate-ready', signal }
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const raw = (q.get('symbol') || 'BTC').toUpperCase()
  const symbol = raw.replace(/[^A-Z0-9]/g, '')
  const requested = q.get('interval') || '1h'
  const interval: AllowedInterval = ALLOWED_INTERVALS.includes(requested as AllowedInterval)
    ? (requested as AllowedInterval)
    : '1h'

  try {
    const { candles, provider } = await fetchMarketData(symbol, interval)
    // Barcha timeframe grafik tahlili faqat yopilgan shamlar asosida hisoblansin.
    // Ochiq sham narx o'zgarishi bilan BUY/SELL yo'nalishini vaqtincha almashtirmasin.
    const analysisCandles = candles.length > 1 ? candles.slice(0, -1) : candles
    let result = analyze(analysisCandles, interval)

    // Saytdagi H1 grafik natijasi ham Telegram skaneri kabi H4 yo'nalishiga bo'ysunadi.
    // H4 ning yopilmagan oxirgi shamini hisobga olmaymiz.
    if (interval === '1h') {
      const h1TrendCross = detectEmaTrendCross(analysisCandles)
      if (h1TrendCross) {
        const crossSide = h1TrendCross.type
        const lastPrice = analysisCandles.at(-1)?.close ?? 0
        const levels = crossSide === 'SELL'
          ? shortLevels(analysisCandles, lastPrice, '1h')
          : longLevels(analysisCandles, lastPrice, '1h')
        result = {
          ...result,
          side: crossSide,
          signalTone: 'strong',
          signalBlocked: false,
          entryLow: levels.entryLow,
          entryHigh: levels.entryHigh,
          invalidation: levels.invalidation,
          tp: levels.tp,
          support: levels.support,
          resistance: levels.resistance,
          summary: crossSide === 'BUY'
            ? `H1 grafikda kuchli bullish strukturali signal: EMA20 EMA50 ni pastdan yuqoriga kesib o'tdi va RSI 50 darajasidan yuqoriga chiqdi. H4 filtri bu signalga tatbiq etilmaydi. Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlansa, o'sish ehtimoli bor. Signal ${fmt(levels.invalidation)} dan pastda yopilishda bekor bo'ladi.`
            : `H1 grafikda kuchli bearish strukturali signal: EMA20 EMA50 ni yuqoridan pastga kesib o'tdi va RSI 50 darajasidan pastga tushdi. H4 filtri bu signalga tatbiq etilmaydi. Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlansa, pasayish ehtimoli bor. Signal ${fmt(levels.invalidation)} dan yuqorida yopilishda bekor bo'ladi.`,
        }
      } else {
      const h4Raw = await fetchGate(symbol, '4h')
      const h4Candles = h4Raw.length > 1 ? h4Raw.slice(0, -1) : h4Raw
      if (h4Candles.length >= 60) {
        const h4 = analyze(h4Candles, '4h')
        // H4 yo'nalishi asosiy. RSI ekstremal zonadan qaytish signali H4 ga zid bo'lsa,
        // uni qarama-qarshi signalga aylantirmaymiz — signalni bloklaymiz.
        const h4AllowedSide: 'BUY' | 'SELL' = h4.side
        if (result.rsiExtremeReversal && result.side !== h4AllowedSide) {
          result = { ...result, signalBlocked: true }
        } else {
          const lastPrice = analysisCandles.at(-1)?.close ?? 0
          const levels = h4AllowedSide === 'SELL'
            ? shortLevels(analysisCandles, lastPrice, '1h')
            : longLevels(analysisCandles, lastPrice, '1h')

          result = {
            ...result,
            side: h4AllowedSide,
            signalTone: 'caution',
            entryLow: levels.entryLow,
            entryHigh: levels.entryHigh,
            invalidation: levels.invalidation,
            tp: levels.tp,
            support: levels.support,
            resistance: levels.resistance,
            // ASOSIY XULOSA H1 ning o'z trendini saqlaydi; faqat signal tomoni va
            // unga mos narx darajalari H4 filtri bo'yicha olinadi.
            summary: h4AllowedSide === 'SELL'
              ? result.trend === 'NEUTRAL'
                ? `H1 grafikda trend NEUTRAL: EMA, RSI va MACD to'liq mos emas, ammo H4 filtri SELL yo'nalishini belgiladi. ` +
                  `Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlanib qolsa, pasayish ehtimoli bor. ` +
                  `Agar narx ${fmt(levels.invalidation)} dan yuqorisida yopilsa, signal bekor bo'ladi.`
                : result.trend === 'BEARISH'
                  ? `H1 grafikda trend BEARISH: narx EMA20 ostida, EMA20 EMA50 dan pastda, RSI va MACD bearish holatni tasdiqlaydi. Signal yo'nalishi H4 filtri bilan ham mos. ` +
                    `Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlanib qolsa, pasayish ehtimoli bor. ` +
                    `Agar narx ${fmt(levels.invalidation)} dan yuqorisida yopilsa, signal bekor bo'ladi.`
                  : `H1 grafikda trend BULLISH, biroq H4 filtri SELL yo'nalishini belgiladi. ` +
                    `Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlanib qolsa, pasayish ehtimoli bor. ` +
                    `Agar narx ${fmt(levels.invalidation)} dan yuqorisida yopilsa, signal bekor bo'ladi.`
              : result.trend === 'NEUTRAL'
                ? `H1 grafikda trend NEUTRAL: EMA, RSI va MACD to'liq mos emas, ammo H4 filtri BUY yo'nalishini belgiladi. ` +
                  `Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlanib qolsa, o'sish ehtimoli bor. ` +
                  `Agar narx ${fmt(levels.invalidation)} dan pastida yopilsa, signal bekor bo'ladi.`
                : result.trend === 'BULLISH'
                  ? `H1 grafikda trend BULLISH: narx EMA20 ustida, EMA20 EMA50 dan yuqorida, RSI va MACD bullish holatni tasdiqlaydi. Signal yo'nalishi H4 filtri bilan ham mos. ` +
                    `Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlanib qolsa, o'sish ehtimoli bor. ` +
                    `Agar narx ${fmt(levels.invalidation)} dan pastida yopilsa, signal bekor bo'ladi.`
                  : `H1 grafikda trend BEARISH, biroq H4 filtri BUY yo'nalishini belgiladi. ` +
                    `Agar ${fmt(levels.entryLow)}–${fmt(levels.entryHigh)} kirish zonasi saqlanib qolsa, o'sish ehtimoli bor. ` +
                    `Agar narx ${fmt(levels.invalidation)} dan pastida yopilsa, signal bekor bo'ladi.`,
          }
        }
      }
      }
    }

    // W1 NEUTRAL bo'lsa — D1 EMA yo'nalishiga yumshoq moslash
    if (interval === '1w') {
      result = await applyD1EmaToW1IfNeutral(symbol, analysisCandles, result)
    }

    // D1 va W1 signal yo'nalishi ham H4 ning yopilgan shamlar asosidagi tomoni bilan bir xil.
    // ASOSIY XULOSA matni o'zgartirilmaydi.
    if (interval === '1d' || interval === '1w') {
      result = await alignHigherTimeframeToH4(symbol, interval, analysisCandles, result)
    }

    // Narx darajasidan qaytish belgisi ham yakuniy H4 yo'nalishiga mos bo'lishi shart.
    if (result.priceLevelRejection && result.priceLevelRejection.type !== result.side) {
      result = { ...result, priceLevelRejection: null }
    } else if (result.priceLevelRejection && !result.summary.includes('darajasidan qaytdi')) {
      const rejection = result.priceLevelRejection
      result = {
        ...result,
        summary: result.summary + ` Narx ${fmt(rejection.level)} ${rejection.type === 'BUY' ? 'support' : 'resistance'} darajasidan qaytdi: yopilgan shamdagi ${rejection.type === 'BUY' ? 'pastki soya va support ustida yopilish' : 'yuqori soya va resistance ostida yopilish'} tasdig‘i olindi. Narx darajasidan qaytish signali.`,
      }
    }
    // H1, D1 va W1 grafiklarida faqat H4 yo'nalishiga mos EMA20 pullback belgisi ko'rsatiladi.
    // H4 grafigida esa o'z timeframe'ining pullback belgisi saqlanadi.
    if (result.emaPullback || result.ema50Pullback) {
      let h4MarkerDirection: 'BUY' | 'SELL' | null = null
      if (interval === '4h') {
        h4MarkerDirection = result.side
      } else {
        const h4ForMarkerRaw = await fetchGate(symbol, '4h')
        const h4ForMarker = h4ForMarkerRaw.length > 1
          ? h4ForMarkerRaw.slice(0, -1)
          : h4ForMarkerRaw
        if (h4ForMarker.length >= 60) {
          h4MarkerDirection = analyze(h4ForMarker, '4h').side
        }
      }
      if (h4MarkerDirection) {
        result = {
          ...result,
          emaPullback: result.emaPullback?.type === h4MarkerDirection ? result.emaPullback : null,
          ema50Pullback: result.ema50Pullback?.type === h4MarkerDirection ? result.ema50Pullback : null,
        }
      }
    }

    const scannerSecret = process.env.CRON_SECRET
    const scannerHeader = req.headers.get('x-signal-scanner-secret')
    const isScannerRequest = Boolean(scannerSecret) && scannerHeader === scannerSecret

    let signalNotify: {
      tracked: boolean
      telegram: boolean
      reason?: string
      signal?: {
        side: 'BUY' | 'SELL'
        symbol: string
        timeframe: 'H1' | 'H4' | 'D1'
        entryLow: number
        entryHigh: number
        tp: number[]
        sl: number
        trend?: string
        rsi?: number
        eventId?: string
        eventType?: 'EMA20_PULLBACK' | 'EMA50_PULLBACK' | 'SR_REJECTION'
      }
    } | null = null
    if (isScannerRequest && TELEGRAM_INTERVALS.has(interval)) {
      try {
        signalNotify = await notifyTelegramForNewSignal(symbol, interval, candles)
      } catch (telegramError: any) {
        console.error('Telegram signal notification failed:', telegramError)
        signalNotify = {
          tracked: false,
          telegram: false,
          reason: `error:${telegramError?.message || 'unknown'}`.slice(0, 120),
        }
      }
    }

    return NextResponse.json({
      symbol,
      interval,
      provider,
      candles,
      result,
      signalNotify,
      generatedAt: new Date().toISOString(),
    }, { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate', Pragma: 'no-cache', Expires: '0' } })
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message || "Market data serveriga ulanib bo'lmadi." },
      { status: 502 }
    )
  }
}
