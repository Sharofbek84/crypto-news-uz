import type { Candle } from './technical-helpers-a'

export type EmaPullbackSignal = {
  type: 'BUY' | 'SELL'
  index: number
  price: number
  ema20: number
  emaValue: number
  emaPeriod: 20 | 50
}

function emaSeries(values: number[], period: number): number[] {
  if (!values.length) return []
  const k = 2 / (period + 1)
  const out: number[] = []
  let prev = values[0]
  out.push(prev)
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k)
    out.push(prev)
  }
  return out
}

/** EMA20 yoki EMA50 ga trend yo'nalishidagi qaytish va undan rebound. */
export function detectEmaPullback(
  candles: Candle[],
  opts?: { lookback?: number; tolPct?: number; cooldown?: number; period?: 20 | 50 }
): EmaPullbackSignal | null {
  const period = opts?.period ?? 20
  if (candles.length < 55) return null

  const lookback = opts?.lookback ?? 40
  const tolPct = opts?.tolPct ?? 0.003
  const cooldown = opts?.cooldown ?? 5
  const closes = candles.map((c) => c.close)
  const e20s = emaSeries(closes, 20)
  const e50s = emaSeries(closes, 50)
  const targetSeries = period === 20 ? e20s : e50s
  const from = Math.max(50, candles.length - lookback)
  const found: EmaPullbackSignal[] = []
  let lastSignalIndex = -999

  for (let i = from; i < candles.length; i++) {
    if (i - lastSignalIndex < cooldown) continue
    const c = candles[i]
    const e20 = e20s[i]
    const target = targetSeries[i]
    const e50 = e50s[i]
    if (!e20 || !target || !e50) continue

    const tol = Math.max(target * tolPct, target * 0.0005)
    const body = Math.abs(c.close - c.open)
    const range = c.high - c.low
    if (range <= 0) continue

    if (e20 > e50) {
      const touched = c.low <= target + tol
      const closedAbove = c.close > target
      const lowerWick = Math.min(c.open, c.close) - c.low
      const bounced = lowerWick >= body * 0.25 || lowerWick >= range * 0.2
      let wasAbove = 0
      for (let j = Math.max(from, i - 4); j < i; j++) {
        if (candles[j].close > targetSeries[j] - tol) wasAbove++
      }
      if (touched && closedAbove && bounced && wasAbove >= 1) {
        found.push({ type: 'BUY', index: i, price: c.close, ema20: e20, emaValue: target, emaPeriod: period })
        lastSignalIndex = i
      }
    } else if (e20 < e50) {
      const touched = c.high >= target - tol
      const closedBelow = c.close < target
      const upperWick = c.high - Math.max(c.open, c.close)
      const bounced = upperWick >= body * 0.25 || upperWick >= range * 0.2
      let wasBelow = 0
      for (let j = Math.max(from, i - 4); j < i; j++) {
        if (candles[j].close < targetSeries[j] + tol) wasBelow++
      }
      if (touched && closedBelow && bounced && wasBelow >= 1) {
        found.push({ type: 'SELL', index: i, price: c.close, ema20: e20, emaValue: target, emaPeriod: period })
        lastSignalIndex = i
      }
    }
  }

  return found.length ? found[found.length - 1] : null
}

export function detectEma50Pullback(
  candles: Candle[],
  opts?: { lookback?: number; tolPct?: number; cooldown?: number }
): EmaPullbackSignal | null {
  return detectEmaPullback(candles, { ...opts, period: 50 })
}
