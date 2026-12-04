import { NextResponse } from 'next/server'
import { getRedis } from '@/lib/redis'

export const dynamic = 'force-dynamic'

const RECENT_SIGNALS_KEY = 'signals:recent'
const SIGNAL_COOLDOWN_MS = 4 * 60 * 60 * 1000
const RECENT_SIGNALS_LIMIT = 10

export type RecentSignal = {
  side: 'BUY' | 'SELL'
  symbol: string
  timeframe: 'H1' | 'H4' | 'D1'
  entryLow: number
  entryHigh: number
  tp: number[]
  sl: number
  trend?: string | null
  rsi?: number | null
  createdAt: string
}

export async function GET() {
  try {
    const redis = getRedis()
    if (!redis) {
      return NextResponse.json({ signals: [], source: 'none' })
    }

    // Eski yozuvlardagi dublikatlarni ham tekshirish uchun oxirgi 50 ta yozuv olinadi.
    const raw = await redis.lrange(RECENT_SIGNALS_KEY, 0, 49)
    const signals: RecentSignal[] = []
    const latestBySymbol = new Map<string, number>()

    for (const item of raw) {
      try {
        const parsed = typeof item === 'string' ? JSON.parse(item) : item
        if (!parsed || !parsed.symbol || !parsed.side || !parsed.timeframe) continue

        const symbol = String(parsed.symbol).toUpperCase()
        const createdAt = Date.parse(String(parsed.createdAt || ''))
        const previousAt = latestBySymbol.get(symbol)

        // Bir coin bo'yicha BUY/SELL va H1/H4/D1 farqidan qat'i nazar 4 soatda bitta yozuv.
        if (
          previousAt !== undefined &&
          Number.isFinite(createdAt) &&
          previousAt - createdAt < SIGNAL_COOLDOWN_MS
        ) {
          continue
        }

        signals.push({ ...parsed, symbol } as RecentSignal)
        if (Number.isFinite(createdAt)) latestBySymbol.set(symbol, createdAt)
        if (signals.length >= RECENT_SIGNALS_LIMIT) break
      } catch {
        // skip invalid entries
      }
    }

    return NextResponse.json({
      signals,
      count: signals.length,
      source: 'redis',
      generatedAt: new Date().toISOString(),
    })
  } catch (error) {
    console.error('Recent signals fetch failed:', error)
    return NextResponse.json({ signals: [], source: 'error' })
  }
}
