'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import CryptoAnalystAI from './CryptoAnalystAI'
import CleanChart from './CleanChart'

const coins = ['BTC', 'ETH', 'LTC', 'SOL', 'BNB', 'NEAR', 'GRAM', 'SUI', 'APT', 'ATOM', 'XAUT', 'XRP', 'XLM', 'BCH', 'LINK', 'AVAX']
const intervals = [
  ['1h', 'H1'],
  ['4h', 'H4'],
  ['1d', 'D1'],
  ['1w', 'W1'],
] as const

function money(n: number) {
  if (!Number.isFinite(n)) return '-'
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (n >= 1) return n.toFixed(4)
  return n.toPrecision(4)
}
function money$(n: number) {
  return '$' + money(n)
}
function tfShort(i: string) {
  return ({ '1h': 'H1', '4h': 'H4', '1d': 'D1', '1w': 'W1' } as any)[i] || i
}

type AnalysisLevels = {
  side?: string
  support?: number[]
  resistance?: number[]
  invalidation: number
  entryHigh: number
  tp: number[]
}

function bearishLevels(r: AnalysisLevels): number[] {
  const sl = r.invalidation
  const threshold = r.side === 'SELL' ? r.entryHigh : sl
  const supports = (r.support || []).filter((s) => threshold > s).sort((a, b) => b - a)
  const s1 = supports[0] ?? sl * 0.992
  const s2 = supports[1] ?? (supports[0] ? supports[0] * 0.995 : sl * 0.985)
  const deep = supports.length >= 2 ? supports[supports.length - 1] : sl * 0.97
  const levels = r.side === 'SELL' ? [r.tp[0], r.tp[1], r.tp[2]] : [sl, s1, s2, deep]
  const unique: number[] = []
  for (const v of levels.sort((a, b) => b - a)) {
    if (!unique.length || Math.abs(unique[unique.length - 1] - v) / (Math.abs(sl) || 1) > 0.0015) unique.push(v)
  }
  while (unique.length < 4) unique.push(unique[unique.length - 1] * 0.99)
  return unique.slice(0, 4)
}

function bullishSellLevels(r: AnalysisLevels): number[] {
  const sl = r.invalidation
  const above = (r.resistance || []).filter((x) => x > sl).sort((a, b) => a - b)
  const r1 = above[0] ?? sl * 1.008
  const r2 = above[1] ?? (above[0] ? above[0] * 1.006 : sl * 1.016)
  const unique: number[] = []
  for (const v of [sl, r1, r2].sort((a, b) => a - b)) {
    if (!unique.length || Math.abs(unique[unique.length - 1] - v) / (Math.abs(sl) || 1) > 0.0015) unique.push(v)
  }
  while (unique.length < 3) unique.push(unique[unique.length - 1] * 1.008)
  return unique.slice(0, 3)
}

export default function PremiumAnalyst() {
  const searchParams = useSearchParams()
  const urlSymbol = (searchParams.get('symbol') || '').toUpperCase()
  const initial = coins.includes(urlSymbol) ? urlSymbol : 'BTC'
  const [coin, setCoin] = useState(initial)
  const [interval, setInterval] = useState('1h')
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [recentSignals, setRecentSignals] = useState<any[]>([])

  useEffect(() => {
    let active = true
    const loadRecentSignals = async () => {
      try {
        const response = await fetch('/api/signals/recent', { cache: 'no-store' })
        const payload = await response.json()
        if (active && response.ok && Array.isArray(payload.signals)) {
          setRecentSignals(payload.signals.slice(0, 10))
        }
      } catch {
        // Keep the last successfully loaded signal history visible.
      }
    }
    loadRecentSignals()
    const timer = window.setInterval(loadRecentSignals, 60_000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (coins.includes(urlSymbol) && urlSymbol !== coin) setCoin(urlSymbol)
  }, [urlSymbol])

  async function load() {
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/analyze?symbol=' + coin + '&interval=' + interval)
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Market data xatosi')
      setData(j)
    } catch (e: any) {
      setError(e.message || 'Xato')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [coin, interval])

  const r = data?.result
  const tf = tfShort(interval)
  const bearPath = r ? bearishLevels(r) : []
  const bullSellPath = r && r.side === 'SELL' ? bullishSellLevels(r) : []

  return (
    <section className="homeAnalyst">
      <div className="homeAnalystHead">
        <div>
          <h2>Kengaytirilgan kripto bozor tahlili</h2>
          <p>Jonli market data asosida avtomatik BUY/SELL · Entry · TP · SL va texnik xulosa</p>
        </div>
        <div className="homeControls">
          <select value={coin} onChange={(e) => setCoin(e.target.value)}>
            {coins.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select value={interval} onChange={(e) => setInterval(e.target.value)}>
            {intervals.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <button onClick={load}>Yangilash</button>
        </div>
      </div>

      {loading && <div className="homeLoading">Ma'lumot yuklanmoqda…</div>}
      {error && <div className="homeLoading error">{error}</div>}
      {!loading && !error && r && data?.candles && (
        <>
          <div className="homeChartPanel">
            <CleanChart candles={data.candles} result={r} coin={coin} interval={interval} />
          </div>



          <div className="homeAnalysis proAnalysis">
            <div className="proCard">
              <div className="proRow">
                <span>TREND</span>
                <strong className={r.trend === 'BULLISH' ? 'bullText' : r.trend === 'BEARISH' ? 'bearText' : ''}>
                  {r.trend}
                </strong>
              </div>
              <div className="proRow">
                <span>SIGNAL</span>
                <strong className={r.side === 'SELL' ? 'bearText' : 'bullText'}>{r.side || '-'}</strong>
              </div>
              <div className="proRow">
                <span>RSI (14)</span>
                <strong>{Number(r.rsi).toFixed(2)}</strong>
              </div>
              <p className="proNote">
                {r.rsi >= 50
                  ? "RSI 50 dan yuqorida, bu bullish momentumni ko'rsatadi."
                  : 'RSI 50 dan past, momentum susaygan.'}
              </p>
              <div className="proRow">
                <span>ASOSIY XULOSA</span>
              </div>
              <p className="proSummary">{r.summary}</p>
            </div>

            <div className="proCard">
              <div className={`proBox ${r.side === 'SELL' ? 'red' : 'green'}`}>
                <b>KIRISH ZONASI ({r.side === 'SELL' ? 'SELL' : 'BUY'})</b>
                <strong>
                  {money$(r.entryLow)} – {money$(r.entryHigh)}
                </strong>
              </div>
              <div className="proBox red">
                <b>STOP LOSS (SL)</b>
                <strong>{money$(r.invalidation)}</strong>
                <small>
                  {r.side === 'SELL' ? 'yuqorisida' : 'pastida'} {tf} candle yopilsa
                </small>
              </div>
              <div className="proBox tp">
                <b>TAKE PROFIT (TP)</b>
                <div className="tpLine">
                  <span>TP1</span>
                  <strong>{money$(r.tp?.[0])}</strong>
                </div>
                <div className="tpLine">
                  <span>TP2</span>
                  <strong>{money$(r.tp?.[1])}</strong>
                </div>
                <div className="tpLine">
                  <span>TP3</span>
                  <strong>{money$(r.tp?.[2])}</strong>
                </div>
              </div>
            </div>

            <div className="proCard bullCard">
              <h3 className="bullText">BULLISH SENARIY · {tf}</h3>
              <p>{r.bullish}</p>
              <div className="levelPath greenPath">
                {r.side === 'SELL'
                  ? <>{money$(bullSellPath[0])} ↑ {money$(bullSellPath[1])} ↑ {money$(bullSellPath[2])}</>
                  : <>{money$(r.entryHigh)} ↑ {money$(r.tp[0])} ↑ {money$(r.tp[1])} ↑ {money$(r.tp[2])}</>}
              </div>
            </div>

            <div className="proCard bearCard">
              <h3 className="bearText">BEARISH SENARIY · {tf}</h3>
              <p>{r.bearish}</p>
              <div className="levelPath redPath">
                {r.side === 'SELL'
                  ? <>{money$(r.tp[0])} ↓ {money$(r.tp[1])} ↓ {money$(r.tp[2])}</>
                  : <>{money$(bearPath[0])} ↓ {money$(bearPath[1])} ↓ {money$(bearPath[2])} ↓ {money$(bearPath[3])}</>}
              </div>
            </div>
          </div>

          <CryptoAnalystAI coin={coin} interval={interval} analysis={r} />

          <p className="homeDisclaimer">
            Eslatma: Ushbu tahlil faqat axborot maqsadida. Investitsiya tavsiyasi emas. Savdo qilishdan oldin o'zingiz
            tahlil qiling. Kripto bozorida savdo qilish yuqori riskli faoliyat turi hisoblanadi.
          </p>

          <section style={{ marginTop: 22, padding: 18, border: '1px solid var(--border, #263244)', borderRadius: 14, background: 'var(--card, #101722)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 18 }}>Eng yangi 10 ta signal</h3>
              <span style={{ fontSize: 12, opacity: 0.7 }}>Telegramga yuborilishidan qat’i nazar</span>
            </div>
            {recentSignals.length === 0 ? (
              <p style={{ margin: 0, opacity: 0.7, fontSize: 14 }}>Hozircha yangi signal yo‘q. Yangi texnik BUY/SELL signallari paydo bo‘lgach, shu yerda ko‘rinadi.</p>
            ) : (
              <div style={{ display: 'grid', gap: 9 }}>
                {recentSignals.map((signal, index) => {
                  const isBuy = signal.side === 'BUY'
                  const date = signal.createdAt ? new Date(signal.createdAt) : null
                  return (
                    <button key={signal.symbol + signal.timeframe + signal.createdAt + index} type="button"
                      onClick={() => { setCoin(signal.symbol); setInterval(({ H1: '1h', H4: '4h', D1: '1d', W1: '1w' } as Record<string, string>)[signal.timeframe] || '1h') }}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '11px 12px', borderRadius: 10, border: '1px solid var(--border, #263244)', background: 'rgba(255,255,255,0.025)', color: 'inherit', cursor: 'pointer', flexWrap: 'wrap' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <strong style={{ color: isBuy ? '#20c878' : '#ff5964', minWidth: 42 }}>{signal.side}</strong>
                        <strong>{signal.symbol}</strong>
                        <span style={{ fontSize: 12, opacity: 0.7 }}>{signal.timeframe}</span>
                      </span>
                      <span style={{ fontSize: 13 }}>Entry: {money$(signal.entryLow)} – {money$(signal.entryHigh)}</span>
                      <span style={{ fontSize: 12, opacity: 0.75 }}>{date && Number.isFinite(date.getTime()) ? date.toLocaleString() : ''}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}
    </section>
  )
}
