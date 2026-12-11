import { useEffect, useRef, useState } from 'react'

// Hand-drawn SVG charts in the same style as the dashboard's sales chart. Colours follow the CUSTOMER (fixed slot), never their rank.
// Categorical palette: the validated default from the data-viz skill (adjacent-pair colour-blind separation checked), light mode.
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2']
export const OTHER = '#9aa095'
export const MAX_SLOTS = SERIES.length

const TAU = Math.PI * 2
const arc = (cx, cy, r, a0, a1) => {
  const p = (a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)]
  const [x0, y0] = p(a0), [x1, y1] = p(a1)
  return `M${cx},${cy}L${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}Z`
}

/**
 * Pie of parts of one whole. slices = [{ id, label, value, color }] (positive values only; the caller says what was left out).
 * A legend with the figures sits beside it, so colour is never the only way to read a slice.
 */
export function Pie({ slices, format, totalLabel, ariaLabel }) {
  const [hover, setHover] = useState(null)
  const total = slices.reduce((a, s) => a + s.value, 0)
  const S = 220, c = S / 2, r = c - 4
  const parts = slices.reduce((acc, s) => {
    const a0 = acc.length ? acc[acc.length - 1].a1 : 0
    return [...acc, { ...s, a0, a1: a0 + (s.value / total) * TAU }]
  }, [])
  const onKey = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setHover((h) => ((h ?? -1) + 1) % slices.length)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') setHover((h) => ((h ?? 1) - 1 + slices.length) % slices.length)
    else if (e.key === 'Escape') setHover(null)
  }
  const h = hover == null ? null : parts[hover]
  return (
    <div className="pie">
      <div className="pie-svg">
        <svg viewBox={`0 0 ${S} ${S}`} width={S} height={S} role="img" tabIndex={0} aria-label={ariaLabel} onKeyDown={onKey} onBlur={() => setHover(null)}>
          {parts.length === 1
            ? <circle cx={c} cy={c} r={r} fill={parts[0].color} onPointerEnter={() => setHover(0)} onPointerLeave={() => setHover(null)} />
            : parts.map((p, i) => (
              <path key={p.id} d={arc(c, c, r + (hover === i ? 3 : 0), p.a0, p.a1)} fill={p.color} stroke="var(--card)" strokeWidth="2"
                opacity={hover == null || hover === i ? 1 : 0.55} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
            ))}
          <circle cx={c} cy={c} r={r * 0.52} fill="var(--card)" />
          <text x={c} y={c - 4} textAnchor="middle" className="pie-big">{format(h ? h.value : total)}</text>
          <text x={c} y={c + 14} textAnchor="middle" className="tick">{h ? `${Math.round((h.value / total) * 100)}% · ${h.label.length > 16 ? `${h.label.slice(0, 15)}…` : h.label}` : totalLabel}</text>
        </svg>
      </div>
      <ul className="pie-legend">
        {parts.map((p, i) => (
          <li key={p.id} className={hover === i ? 'on' : ''} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
            <i className="swatch" style={{ background: p.color }} />
            <span className="pl-name">{p.label}</span>
            <b className="mono">{format(p.value)}</b>
            <span className="mono muted pl-pct">{Math.round((p.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const niceMax = (v) => {
  if (v <= 0) return 100
  const p = 10 ** Math.floor(Math.log10(v)); const f = v / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}

/**
 * Stacked columns over time, one segment per customer. periods = [{ key, label, values: { [seriesId]: number } }].
 * Positive values stack up from zero; negative ones (a loss) stack down. Segments are separated by a 2px surface gap.
 */
export function StackedBars({ periods, series, format, ariaLabel }) {
  const wrap = useRef(null)
  const [w, setW] = useState(560)
  const [hover, setHover] = useState(null)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e.contentRect.width))))
    ro.observe(wrap.current)
    return () => ro.disconnect()
  }, [])
  const H = w < 480 ? 230 : 300, m = { t: 12, r: 12, b: 30, l: 52 }
  const iw = w - m.l - m.r, ih = H - m.t - m.b
  const sums = periods.map((p) => {
    let up = 0, down = 0
    for (const s of series) { const v = p.values[s.id] ?? 0; if (v > 0) up += v; else down += v }
    return { up, down }
  })
  // lines at round numbers, one of them zero
  const hi = Math.max(0, ...sums.map((s) => s.up)), lo = Math.min(0, ...sums.map((s) => s.down))
  const step = niceMax((hi - lo) / 4)
  const top = Math.max(step, Math.ceil(hi / step) * step), bottom = 0 - Math.ceil(-lo / step) * step
  const y = (v) => m.t + ih * (1 - (v - bottom) / (top - bottom))
  const slot = iw / Math.max(1, periods.length)
  const bw = Math.min(46, slot * 0.7)
  const ticks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step)
  const every = Math.ceil(periods.length / Math.max(2, Math.floor(iw / 56)))
  const hk = hover == null ? null : periods[hover]
  const onKey = (e) => {
    if (e.key === 'ArrowLeft') setHover((v) => Math.max(0, (v ?? periods.length) - 1))
    else if (e.key === 'ArrowRight') setHover((v) => Math.min(periods.length - 1, (v ?? -1) + 1))
    else if (e.key === 'Escape') setHover(null)
  }
  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${w} ${H}`} width={w} height={H} role="img" tabIndex={0} aria-label={ariaLabel} onKeyDown={onKey} onBlur={() => setHover(null)} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={m.l} x2={w - m.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis0' : 'grid'} />
            <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">{format(t, true)}</text>
          </g>
        ))}
        {periods.map((p, i) => {
          const x = m.l + slot * i + (slot - bw) / 2
          let up = 0, down = 0
          const segs = series.map((s) => {
            const v = p.values[s.id] ?? 0
            if (v === 0) return null
            const y0 = v > 0 ? up : down
            const y1 = y0 + v
            if (v > 0) up = y1; else down = y1
            const yt = y(Math.max(y0, y1)), yb = y(Math.min(y0, y1))
            return <rect key={s.id} x={x} y={yt} width={bw} height={Math.max(0, yb - yt - 2)} rx="3" fill={s.color} opacity={hover == null || hover === i ? 1 : 0.5} />
          })
          return (
            <g key={p.key}>
              {segs}
              <rect x={m.l + slot * i} y={m.t} width={slot} height={ih} fill="transparent" onPointerEnter={() => setHover(i)} onPointerMove={() => setHover(i)} />
              {i % every === 0 && <text x={x + bw / 2} y={H - 9} textAnchor="middle" className="tick">{p.label}</text>}
            </g>
          )
        })}
      </svg>
      {hk && (
        <div className="tip" style={{ left: Math.min(Math.max(m.l + slot * hover + slot / 2, 100), w - 100) }} role="status">
          <div className="tip-h">{hk.label}</div>
          {series.filter((s) => (hk.values[s.id] ?? 0) !== 0).sort((a, b) => (hk.values[b.id] ?? 0) - (hk.values[a.id] ?? 0)).map((s) => (
            <div className="tip-r" key={s.id}><i className="swatch" style={{ background: s.color }} /><b>{format(hk.values[s.id])}</b><span>{s.label}</span></div>
          ))}
        </div>
      )}
    </div>
  )
}
