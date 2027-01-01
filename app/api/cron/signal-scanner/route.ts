import { NextRequest, NextResponse } from 'next/server'
import { sendTelegramSignal } from '@/lib/telegram'
import { getRedis } from '@/lib/redis'

const COINS = ['BTC', 'ETH', 'LTC', 'SOL', 'BNB', 'NEAR', 'GRAM', 'SUI', 'APT', 'ATOM', 'XAUT', 'XRP', 'XLM', 'BCH', 'LINK', 'AVAX']
const INTERVALS = ['1h', '4h', '1d'] as const
const CONCURRENCY = 4
const SIGNAL_COOLDOWN_SECONDS = 4 * 60 * 60
const PREMIUM_RECENT_SIGNALS_KEY = 'premium:signals:recent'
const PREMIUM_RECENT_SIGNALS_LIMIT = 10

function isBlockedH1Signal(signal: { timeframe: string; eventType?: string }) {
  return signal.timeframe === 'H1' && (
    signal.eventType === 'EMA20_PULLBACK' ||
    signal.eventType === 'EMA50_PULLBACK' ||
    signal.eventType === 'SR_REJECTION'
  )
}

// EMA20/EMA50 Pullback signallari hech qaysi timeframe'da Telegramga yuborilmaydi.
// Premium ro'yxati uchun mavjud H1 filtri alohida saqlanadi.
function isBlockedTelegramSignal(signal: { eventType?: string }) {
  return signal.eventType === 'EMA20_PULLBACK' ||
    signal.eventType === 'EMA50_PULLBACK'
}

async function scanOne(baseUrl: string, symbol: string, interval: string, secret: string) {
  const url = new URL('/api/analyze', baseUrl)
  url.searchParams.set('symbol', symbol)
  url.searchParams.set('interval', interval)

  const response = await fetch(url.toString(), {
    method: 'GET',
    cache: 'no-store',
    headers: {
      'User-Agent': 'GoldenWeb-Signal-Scanner/1.0',
      'x-signal-scanner-secret': secret,
    },
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`${symbol}/${interval}: ${response.status} ${body.slice(0, 180)}`)
  }

  const data = await response.json()
  const notify = data?.signalNotify as
    | {
        tracked?: boolean
        telegram?: boolean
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
          eventType?: 'EMA20_PULLBACK' | 'EMA50_PULLBACK' | 'SR_REJECTION' | 'EMA_TREND_CROSS'
        }
      }
    | null
    | undefined

  return {
    symbol,
    interval,
    ok: true,
    telegram: Boolean(notify?.telegram),
    tracked: Boolean(notify?.tracked),
    reason: notify?.reason || (notify ? 'none' : 'no-notify'),
    signal: notify?.signal,
  }
}

export async function GET(request: NextRequest) {
  const expectedSecret = process.env.CRON_SECRET
  const authorization = request.headers.get('authorization')
  const externalSecret = request.headers.get('x-cron-secret')

  const authorized =
    Boolean(expectedSecret) &&
    (authorization === `Bearer ${expectedSecret}` || externalSecret === expectedSecret)

  if (!authorized) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  const baseUrl = new URL(request.url).origin
  const jobs = COINS.flatMap((symbol) => INTERVALS.map((interval) => ({ symbol, interval })))
  const completed: Array<{
    symbol: string
    interval: string
    ok: boolean
    telegram: boolean
    tracked: boolean
    reason: string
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
      eventType?: 'EMA20_PULLBACK' | 'EMA50_PULLBACK' | 'SR_REJECTION' | 'EMA_TREND_CROSS'
    }
  }> = []
  const errors: string[] = []
  const reasonCounts: Record<string, number> = {}
  let telegramSent = 0
  let listedCount = 0
  let trackedCount = 0

  for (let i = 0; i < jobs.length; i += CONCURRENCY) {
    const batch = jobs.slice(i, i + CONCURRENCY)
    const results = await Promise.allSettled(
      batch.map((job) => scanOne(baseUrl, job.symbol, job.interval, expectedSecret!))
    )

    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const v = result.value
        completed.push(v)
        if (v.tracked) trackedCount++
      } else {
        errors.push(
          result.reason instanceof Error
            ? result.reason.message
            : `${batch[index].symbol}/${batch[index].interval}: unknown error`
        )
      }
    })
  }

  // Har bir coin uchun faqat bitta signal: yuqori timeframe ustuvor
  // (D1 > H4 > H1). Yo'nalishdan qat'i nazar, qolgan timeframe'lar bostiriladi.
  const timeframePriority: Record<string, number> = { D1: 3, H4: 2, H1: 1 }
  const candidatesByCoin = new Map<string, typeof completed[number][]>()
  for (const item of completed) {
    if (!item.signal || isBlockedTelegramSignal(item.signal)) continue
    const key = item.symbol.toUpperCase()
    const list = candidatesByCoin.get(key) || []
    list.push(item)
    candidatesByCoin.set(key, list)
  }

  candidatesByCoin.forEach((candidates) => {
    candidates.sort(
      (a, b) =>
        Number(b.signal!.eventType === 'EMA_TREND_CROSS') - Number(a.signal!.eventType === 'EMA_TREND_CROSS') ||
        Number(Boolean(b.signal!.eventId)) - Number(Boolean(a.signal!.eventId)) ||
        timeframePriority[b.signal!.timeframe] - timeframePriority[a.signal!.timeframe]
    )
  })

  const selectedByCoin: Array<{ symbol: string; candidates: typeof completed[number][] }> = []
  candidatesByCoin.forEach((candidates, symbol) => {
    selectedByCoin.push({ symbol, candidates })
  })

  const redis = getRedis()

  // Premium history is independent from Telegram delivery and cooldowns.
  // Store every fresh technical candidate, including non-selected timeframes.
  if (redis) {
    for (const item of completed) {
      const signal = item.signal
      if (!signal || isBlockedH1Signal(signal)) continue
      try {
        const listedKey = signal.eventId
          ? `premium:signal:event:${signal.eventId}`
          : `premium:signal:listed:${signal.symbol.toUpperCase()}:${signal.side}:${signal.timeframe}`
        const listed = await redis.set(listedKey, '1', {
          nx: true,
          ex: SIGNAL_COOLDOWN_SECONDS,
        })
        if (!listed) continue
        const record = {
          side: signal.side,
          symbol: signal.symbol.toUpperCase(),
          timeframe: signal.timeframe,
          entryLow: signal.entryLow,
          entryHigh: signal.entryHigh,
          tp: signal.tp,
          sl: signal.sl,
          trend: signal.trend || null,
          rsi: signal.rsi ?? null,
          eventType: signal.eventType || null,
          createdAt: new Date().toISOString(),
        }
        await redis.lpush(PREMIUM_RECENT_SIGNALS_KEY, JSON.stringify(record))
        await redis.ltrim(PREMIUM_RECENT_SIGNALS_KEY, 0, PREMIUM_RECENT_SIGNALS_LIMIT - 1)
        listedCount++
      } catch (storeErr) {
        console.error('Failed to store Premium recent signal:', storeErr)
      }
    }
  }

  for (const entry of selectedByCoin) {
    const { symbol, candidates } = entry
    const selected = candidates[0]
    const signal = selected.signal!

    // Telegram delivery uses its own independent cooldown and deduplication.
    const cooldownKey = `signal:cooldown:${signal.symbol.toUpperCase()}:${signal.side}`
    let claimed = false

    try {
      if (!redis) throw new Error('Redis is not configured')
      const claim = await redis.set(cooldownKey, '1', {
        nx: true,
        ex: SIGNAL_COOLDOWN_SECONDS,
      })

      if (!claim) {
        selected.reason = selected.reason === 'listed' ? 'listed-telegram-cooldown' : 'suppressed-cooldown'
        for (const suppressed of candidates.slice(1)) {
          suppressed.reason = 'suppressed-same-coin'
        }
        continue
      }
      claimed = true

      await sendTelegramSignal(signal)
      selected.telegram = true
      selected.reason = 'sent-selected-timeframe'
      telegramSent++

      for (const suppressed of candidates.slice(1)) {
        suppressed.reason = 'suppressed-same-coin'
      }
    } catch (error) {
      if (claimed && redis) {
        try {
          await redis.del(cooldownKey)
        } catch (releaseError) {
          errors.push(
            `${symbol}: cooldown release failed: ${releaseError instanceof Error ? releaseError.message : 'unknown error'}`
          )
        }
      }
      errors.push(
        `${symbol}: Telegram/cooldown failed: ${error instanceof Error ? error.message : 'unknown error'}`
      )
      selected.reason = 'telegram-send-error'
    }
  }

  for (const item of completed) {
    reasonCounts[item.reason] = (reasonCounts[item.reason] || 0) + 1
  }

  return NextResponse.json({
    ok: errors.length === 0,
    scanned: jobs.length,
    completed: completed.length,
    telegramSent,
    listedCount,
    trackedCount,
    reasonCounts,
    sentSignals: completed.filter((c) => c.telegram).map(({ signal: _signal, ...item }) => item),
    errors,
    generatedAt: new Date().toISOString(),
  })
}
