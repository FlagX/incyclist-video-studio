import { type PointerEvent, useEffect, useRef, useState } from 'react'
import type { Interval } from '../../core/types'
import { clock, duration, km, num, t } from './i18n'
import { addCorrection, addCut, addSegment, currentSample, endGroup, fullRange, removeItem, seek, setView, splitSegment, updateCut, updateSegment, useStudio } from './store'

const RULER = 18, SEGMENTS = 24, CLIPS = 16, GAP = 4
const TOP = RULER + SEGMENTS + CLIPS + 2 * GAP
const EDGE = 5

const C = { text: '#93a1af', grid: '#2a323b', segment: '#1f9d55', off: '#4b5661', clip: '#1d7fd1', cut: '#e67e22', speed: '#5dade2', ele: '#a3b18a', raw: '#c0392b', select: '#f1c40f', cursor: '#ffffff' }

type Drag = { kind: 'select', from: number } | { kind: 'edge', id: string, type: 'cut' | 'segment', edge: 't0' | 't1' } | { kind: 'pan', x: number, view: Interval }

export const Timeline = () => {
    const state = useStudio()
    const { track, points, placements, project, time, view, selection, selectedId } = state
    const canvas = useRef<HTMLCanvasElement>(null)
    const drag = useRef<Drag>(undefined)
    const downX = useRef(0)
    const [size, setSize] = useState({ w: 800, h: 220 })
    const [hover, setHover] = useState<{ x: number, t: number }>()
    const [delta, setDelta] = useState(5)

    const x = (time: number) => (time - view.t0) / (view.t1 - view.t0) * size.w
    const timeAt = (px: number) => view.t0 + px / size.w * (view.t1 - view.t0)
    const chartH = (size.h - TOP - GAP) / 2

    useEffect(() => {
        const observer = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }))
        observer.observe(canvas.current!.parentElement!)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        const el = canvas.current!
        // React registers wheel listeners as passive, preventDefault needs a real one
        const wheel = (e: WheelEvent) => {
            e.preventDefault()
            const { view } = useStudio.getState(), length = view.t1 - view.t0
            if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                const d = (e.deltaX || e.deltaY) / el.clientWidth * length
                setView({ t0: view.t0 + d, t1: view.t1 + d })
                return
            }
            const f = Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.004), at = view.t0 + e.offsetX / el.clientWidth * length
            setView({ t0: at - (at - view.t0) * f, t1: at + (view.t1 - at) * f })
        }
        el.addEventListener('wheel', wheel, { passive: false })
        return () => el.removeEventListener('wheel', wheel)
    }, [])

    useEffect(() => {
        const el = canvas.current!, dpr = window.devicePixelRatio || 1
        el.width = size.w * dpr; el.height = size.h * dpr
        const g = el.getContext('2d')!
        g.scale(dpr, dpr)
        g.clearRect(0, 0, size.w, size.h)
        g.font = '11px system-ui, sans-serif'
        g.textBaseline = 'middle'
        const range = fullRange()
        if (range.t1 - range.t0 <= 1) return

        const box = (i: Interval, y: number, h: number, color: string) => {
            const a = Math.max(-2, x(i.t0)), b = Math.min(size.w + 2, x(i.t1))
            if (b < 0 || a > size.w) return undefined
            g.fillStyle = color
            g.fillRect(a, y, Math.max(1, b - a), h)
            return { a, w: b - a }
        }
        const label = (text: string, a: number, w: number, y: number) => {
            if (w < 24) return
            g.save(); g.beginPath(); g.rect(a, y - 10, w - 4, 20); g.clip()
            g.fillStyle = '#fff'; g.fillText(text, Math.max(a, 0) + 6, y); g.restore()
        }

        // ruler
        const step = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600].find(s => s / (view.t1 - view.t0) * size.w > 70) ?? 7200
        for (let s = Math.ceil((view.t0 - range.t0) / step) * step; range.t0 + s <= view.t1; s += step) {
            const px = x(range.t0 + s)
            g.fillStyle = C.grid; g.fillRect(px, RULER - 4, 1, size.h)
            g.fillStyle = C.text; g.fillText(duration(s), px + 4, RULER / 2)
        }
        // segments and recordings
        for (const s of project.segments) {
            const b = box(s, RULER, SEGMENTS, s.enabled ? C.segment : C.off)
            if (!b) continue
            label(s.name, b.a, b.w, RULER + SEGMENTS / 2)
            if (s.id === selectedId) { g.strokeStyle = C.cursor; g.lineWidth = 2; g.strokeRect(b.a + 1, RULER + 1, b.w - 2, SEGMENTS - 2) }
            const p = x(s.previewT)
            g.fillStyle = '#fff'; g.beginPath(); g.moveTo(p - 4, RULER); g.lineTo(p + 4, RULER); g.lineTo(p, RULER + 6); g.fill()
        }
        const clipY = RULER + SEGMENTS + GAP
        placements.forEach(p => {
            const b = box({ t0: p.t0, t1: p.t1 - (view.t1 - view.t0) / size.w }, clipY, CLIPS, C.clip)
            if (b) label(p.rec.name, b.a, b.w, clipY + CLIPS / 2)
        })

        const speedY = TOP, eleY = TOP + chartH + GAP
        if (track) {
            const chart = (value: (i: number) => number, min: number, max: number, top: number, color: string, fill: boolean) => {
                const y = (v: number) => top + chartH - 3 - (Math.min(max, Math.max(min, v)) - min) / (max - min) * (chartH - 8)
                g.beginPath()
                const n = track.dist.length
                for (let px = 0; px <= size.w; px++) {
                    const i = Math.round(timeAt(px) - track.t0)
                    if (i < 0 || i >= n) continue
                    g.lineTo(px, y(value(i)))
                }
                g.strokeStyle = color; g.lineWidth = 1.5; g.stroke()
                if (fill) { g.lineTo(Math.min(size.w, x(track.t1)), top + chartH); g.lineTo(Math.max(0, x(track.t0)), top + chartH); g.globalAlpha = 0.18; g.fillStyle = color; g.fill(); g.globalAlpha = 1 }
                return y
            }
            let max = 1, low = Infinity, high = -Infinity
            for (let i = 0; i < track.dist.length; i++) { max = Math.max(max, track.speed[i] * 3.6); low = Math.min(low, track.ele[i]); high = Math.max(high, track.ele[i]) }
            const pad = Math.max(5, (high - low) * 0.1)
            max = Math.min(100, Math.ceil(max / 10) * 10)
            chart(i => track.speed[i] * 3.6, 0, max, speedY, C.speed, true)
            const y = chart(i => track.ele[i], low - pad, high + pad, eleY, C.ele, true)
            g.beginPath()
            const every = Math.max(1, Math.floor(points.length * (view.t1 - view.t0) / (range.t1 - range.t0) / size.w / 2))
            points.forEach((p, i) => { if (i % every === 0 && p.ele !== undefined && p.t >= view.t0 && p.t <= view.t1) g.lineTo(x(p.t), y(p.ele)) })
            g.strokeStyle = C.raw; g.globalAlpha = 0.55; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1
            g.fillStyle = C.text
            g.fillText(`${num(max)} km/h`, 6, speedY + 8)
            g.fillText(`${num(high)} m`, 6, eleY + 8); g.fillText(`${num(low)} m`, 6, eleY + chartH - 8)
        }
        for (const c of project.cuts) {
            g.globalAlpha = c.enabled ? 0.4 : 0.12
            const b = box(c, clipY, size.h - clipY, C.cut)
            g.globalAlpha = 1
            if (b && c.id === selectedId) { g.strokeStyle = C.cut; g.lineWidth = 2; g.strokeRect(b.a, clipY + 1, b.w, size.h - clipY - 2) }
        }
        if (selection) { g.globalAlpha = 0.3; box(selection, RULER, size.h - RULER, C.select); g.globalAlpha = 1 }
        g.fillStyle = C.cursor; g.fillRect(x(time) - 0.5, 0, 1.5, size.h)
    }, [track, points, placements, project, time, view, selection, selectedId, size])

    const hit = (px: number, py: number): { id: string, type: 'cut' | 'segment', edge?: 't0' | 't1' } | undefined => {
        const inSegments = py >= RULER && py < RULER + SEGMENTS
        const list = inSegments ? project.segments : py > RULER + SEGMENTS ? project.cuts : []
        const type = inSegments ? 'segment' as const : 'cut' as const
        for (const i of list) {
            if (Math.abs(px - x(i.t0)) <= EDGE) return { id: i.id, type, edge: 't0' }
            if (Math.abs(px - x(i.t1)) <= EDGE) return { id: i.id, type, edge: 't1' }
        }
        const inside = list.find(i => px > x(i.t0) && px < x(i.t1))
        return inside && { id: inside.id, type }
    }

    const position = (e: PointerEvent) => {
        const r = canvas.current!.getBoundingClientRect()
        return { px: e.clientX - r.left, py: e.clientY - r.top }
    }
    const down = (e: PointerEvent) => {
        const { px, py } = position(e), target = hit(px, py)
        canvas.current!.setPointerCapture(e.pointerId)
        downX.current = px
        if (e.button === 1 || e.altKey) drag.current = { kind: 'pan', x: px, view }
        else if (target?.edge) drag.current = { kind: 'edge', id: target.id, type: target.type, edge: target.edge }
        else drag.current = { kind: 'select', from: timeAt(px) }
        useStudio.setState({ selectedId: target?.id, playing: false })
    }
    const move = (e: PointerEvent) => {
        const { px, py } = position(e), at = timeAt(px), d = drag.current
        setHover({ x: px, t: at })
        if (!d) { canvas.current!.style.cursor = hit(px, py)?.edge ? 'ew-resize' : 'default'; return }
        if (d.kind === 'pan') {
            const shift = (d.x - px) / size.w * (d.view.t1 - d.view.t0)
            setView({ t0: d.view.t0 + shift, t1: d.view.t1 + shift })
        }
        else if (d.kind === 'edge') {
            const list: (Interval & { id: string })[] = d.type === 'cut' ? project.cuts : project.segments
            const item = list.find(i => i.id === d.id)
            if (!item) return
            const value = d.edge === 't0' ? Math.min(at, item.t1 - 1) : Math.max(at, item.t0 + 1);
            (d.type === 'cut' ? updateCut : updateSegment)(d.id, { [d.edge]: value }, `edge-${d.id}-${d.edge}`)
            seek(value)
        }
        else if (Math.abs(px - downX.current) > 4) useStudio.setState({ selection: { t0: Math.min(d.from, at), t1: Math.max(d.from, at) } })
    }
    const up = (e: PointerEvent) => {
        const { px } = position(e), d = drag.current
        drag.current = undefined
        endGroup()
        if (d?.kind === 'select' && Math.abs(px - downX.current) <= 4) { seek(timeAt(px)); useStudio.setState({ selection: undefined }) }
    }

    const h = hover && currentSample(track, hover.t)
    const sel = selection && track && { a: currentSample(track, selection.t0)!, b: currentSample(track, selection.t1)! }

    return <section className="timeline">
        <div className="bar">
            {selection
                ? <>
                    <strong>{duration(selection.t1 - selection.t0)}{sel && ` · ${km(sel.b.dist - sel.a.dist)}`}</strong>
                    <button className="primary" onClick={() => addCut(selection)}>{t('Herausschneiden', 'Cut out')} <kbd>X</kbd></button>
                    <button onClick={() => addSegment(selection)}>{t('Als Abschnitt', 'As segment')} <kbd>S</kbd></button>
                    {track && <>
                        <i />
                        <button onClick={() => addCorrection({ kind: 'straight', ...selection })} title={t('Ersetzt die Positionen durch eine gerade Linie', 'Replaces the positions by a straight line')}>{t('GPS begradigen', 'Straighten GPS')}</button>
                        <button onClick={() => addCorrection({ kind: 'ele-linear', ...selection })} title={t('Konstante Steigung, z.B. für Tunnel und Brücken', 'Constant gradient, e.g. for tunnels and bridges')}>{t('Höhe linear', 'Linear elevation')}</button>
                        <button onClick={() => addCorrection({ kind: 'ele-shift', ...selection, delta })}>{t('Höhe ändern um', 'Change elevation by')}</button>
                        <input type="number" value={delta} step={1} onChange={e => setDelta(Number(e.target.value))} aria-label={t('Meter', 'metres')} /> m
                    </>}
                    <button className="right" onClick={() => setView(selection)}>{t('Auswahl zeigen', 'Show selection')}</button>
                </>
                : <>
                    <span className="muted">{track
                        ? t('Ziehen: Bereich wählen · Ränder ziehen: Schnitt/Abschnitt ändern · Mausrad: Zoom · Umschalt+Mausrad: verschieben', 'Drag: select a range · drag edges: change cut/segment · wheel: zoom · shift+wheel: scroll')
                        : t('Hier erscheinen Geschwindigkeit und Höhenprofil', 'Speed and elevation will appear here')}</span>
                    {selectedId && <button onClick={() => removeItem(selectedId)}>{t('Markierung löschen', 'Delete selected')} <kbd>{t('Entf', 'Del')}</kbd></button>}
                    {project.segments.some(s => time > s.t0 + 5 && time < s.t1 - 5) && <button className="right" onClick={splitSegment}>{t('Abschnitt hier teilen', 'Split segment here')}</button>}
                    <button className={project.segments.some(s => time > s.t0 + 5 && time < s.t1 - 5) ? '' : 'right'} onClick={() => setView(fullRange())}>{t('Alles zeigen', 'Show all')}</button>
                </>}
        </div>
        <div className="canvas">
            <canvas ref={canvas} style={{ width: size.w, height: size.h }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => setHover(undefined)} />
            {hover && h && <span className="tip" style={{ left: Math.min(size.w - 230, hover.x + 12) }}>{clock(hover.t)} · {km(h.dist)} · {num(h.speed * 3.6)} km/h · {num(h.ele)} m</span>}
        </div>
    </section>
}
