import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { RoutePoint } from '../../core/route'
import { gradientAt } from '../../core/track'
import type { Candidate } from '../../core/types'
import { GRADIENTS, gradientColor } from './gradient'
import { duration, km, num, t } from './i18n'
import { currentSample, seek, useStudio } from './store'
import { usePlan } from './widgets'

const LEFT = 52, RIGHT = 12, TOP = 20, BOTTOM = 18, SPACE = 14
const INK = '#93a1af', GRID = '#2a323b', SPEED = '#5dade2'

interface Sample extends RoutePoint { kmh: number, gradient: number }

/** The candidate as Incyclist will show it: over the distance, without what is cut out */
export const ProfileView = ({ candidate }: { candidate: Candidate }) => {
    const { track, time } = useStudio()
    const plan = usePlan(candidate)
    const canvas = useRef<HTMLCanvasElement>(null)
    const [size, setSize] = useState({ w: 800, h: 220 })
    const [hover, setHover] = useState<number>()

    const samples = useMemo((): Sample[] => {
        const points = plan?.route?.points ?? []
        if (!track) return []
        return points.map((p, i) => {
            const a = points[Math.max(0, i - 1)], b = p.cut || !i ? points[i + 1] ?? p : p, from = p.cut ? p : a
            const kmh = b.ms > from.ms ? (b.distance - from.distance) / (b.ms - from.ms) * 3600 : 0
            return { ...p, kmh, gradient: gradientAt(track, currentSample(track, p.t)!.dist) }
        })
    }, [plan, track])
    const total = samples.at(-1)?.distance ?? 1
    const width = size.w - LEFT - RIGHT
    const eleH = Math.round((size.h - TOP - BOTTOM - SPACE) * 0.6), speedY = TOP + eleH + SPACE, speedH = size.h - BOTTOM - speedY

    const index = samples.findIndex(s => s.t > time)
    const current = samples[index < 0 ? samples.length - 1 : Math.max(0, index - 1)]
    const at = (px: number) => {
        const d = (px - LEFT) / width * total
        return samples.reduce((best, s) => Math.abs(s.distance - d) < Math.abs(best.distance - d) ? s : best, samples[0])
    }

    useEffect(() => {
        const observer = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }))
        observer.observe(canvas.current!.parentElement!)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        const el = canvas.current!, dpr = window.devicePixelRatio || 1
        el.width = size.w * dpr; el.height = size.h * dpr
        const g = el.getContext('2d')!
        g.scale(dpr, dpr)
        g.font = '11px system-ui, sans-serif'
        g.textBaseline = 'middle'
        if (samples.length < 2) return
        const x = (d: number) => LEFT + d / total * width
        const low = Math.min(...samples.map(s => s.ele)), high = Math.max(...samples.map(s => s.ele)), span = Math.max(20, (high - low) * 1.15)
        const base = low - span * 0.08
        const eleY = (v: number) => TOP + eleH - (v - base) / span * eleH
        const top = Math.max(20, Math.ceil(Math.max(...samples.map(s => s.kmh)) / 10) * 10)
        const kmhY = (v: number) => speedY + speedH - Math.min(1, v / top) * speedH

        g.textAlign = 'right'
        for (const [y, text] of [[eleY(high), `${num(high)} m`], [eleY(low), `${num(low)} m`], [kmhY(top), `${num(top)} km/h`], [kmhY(0), '0']] as const) {
            g.fillStyle = GRID; g.fillRect(LEFT, y, width, 1)
            g.fillStyle = INK; g.fillText(text, LEFT - 6, y)
        }
        g.textAlign = 'center'
        const step = [100, 200, 500, 1000, 2000, 5000, 10000, 20000].find(s => s / total * width > 70) ?? 50000
        for (let d = 0; d < total; d += step) { g.fillStyle = INK; g.fillText(`${num(d / 1000, step < 1000 ? 1 : 0)} km`, Math.max(LEFT + 12, x(d)), size.h - BOTTOM / 2) }

        for (let i = 1; i < samples.length; i++) {
            const a = samples[i - 1], b = samples[i]
            g.fillStyle = gradientColor(b.gradient)
            g.beginPath(); g.moveTo(x(a.distance), TOP + eleH); g.lineTo(x(a.distance), eleY(a.ele)); g.lineTo(x(b.distance) + 0.6, eleY(b.ele)); g.lineTo(x(b.distance) + 0.6, TOP + eleH); g.fill()
        }
        g.lineWidth = 2; g.lineJoin = 'round'
        for (const [color, y] of [['#e6ebf0', (s: Sample) => eleY(s.ele)], [SPEED, (s: Sample) => kmhY(s.kmh)]] as const) {
            g.strokeStyle = color; g.beginPath(); samples.forEach(s => g.lineTo(x(s.distance), y(s))); g.stroke()
        }
        g.textAlign = 'left'
        for (const s of samples.filter(s => s.cut)) {
            g.strokeStyle = '#e67e22'; g.lineWidth = 1; g.setLineDash([4, 3])
            g.beginPath(); g.moveTo(x(s.distance), TOP - 6); g.lineTo(x(s.distance), size.h - BOTTOM); g.stroke(); g.setLineDash([])
            g.fillStyle = INK; g.fillText('✂', x(s.distance) - 4, TOP - 11)
        }
        g.fillStyle = '#fff'
        if (current) g.fillRect(x(current.distance) - 1, TOP - 4, 2, size.h - BOTTOM - TOP + 4)
        if (hover !== undefined) { g.globalAlpha = 0.5; g.fillRect(x(at(hover).distance), TOP, 1, size.h - BOTTOM - TOP); g.globalAlpha = 1 }
    }, [samples, size, current, hover])

    const position = (e: PointerEvent) => e.clientX - canvas.current!.getBoundingClientRect().left
    const jump = (e: PointerEvent) => { if (samples.length) seek(at(position(e)).t) }
    const h = hover !== undefined && samples.length ? at(hover) : undefined

    return <section className="timeline profile">
        <div className="bar">
            {current && <div className="numbers"><b>{km(current.distance)}</b><b>{num(current.gradient, 1)} %</b><b>{num(current.ele)} m</b><b>{num(current.kmh, 1)} km/h</b><small>{duration(current.ms / 1000)} / {duration(plan!.route!.duration)}</small></div>}
            <ul className="legend right" aria-label={t('Steigung', 'Gradient')}>{GRADIENTS.map(g => <li key={g.color}><i style={{ background: g.color }} />{g.label}</li>)}</ul>
        </div>
        <div className="canvas">
            <canvas ref={canvas} style={{ width: size.w, height: size.h }} aria-label={t('Höhenprofil und Geschwindigkeit des Kandidaten', 'Elevation profile and speed of the candidate')}
                onPointerDown={e => { canvas.current!.setPointerCapture(e.pointerId); jump(e) }} onPointerMove={e => { setHover(position(e)); if (e.buttons & 1) jump(e) }} onPointerLeave={() => setHover(undefined)} />
            {h && <span className="tip" style={{ left: Math.min(size.w - 260, hover! + 12) }}>{km(h.distance)} · {num(h.ele)} m · {num(h.gradient, 1)} % · {num(h.kmh, 1)} km/h</span>}
        </div>
    </section>
}
