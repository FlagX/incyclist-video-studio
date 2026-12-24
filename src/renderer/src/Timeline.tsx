import { type MouseEvent, type PointerEvent, useEffect, useRef, useState } from 'react'
import type { Issue } from '../../core/issues'
import { gradientAt } from '../../core/track'
import type { Cut, Interval } from '../../core/types'
import { gradientColor } from './gradient'
import { clock, duration, km, num, t } from './i18n'
import {
    addCandidate, addCut, closeCandidate, currentSample, endGroup, fullRange, matchTime, openCandidate, removeItem, seek, setEdge, setMarker, setStep, setView, showIssue, showRange, toggleCut, updateCut, useStudio, viewRange
} from './store'
import { ContextMenu, issueMenu, issueText, type MenuItem, STATES, stateText } from './Tasks'
import { usePlan } from './widgets'

const RULER = 18, CANDIDATES = 24, CLIPS = 16, STOPS = 20, GAP = 4
const CLIP_Y = RULER + CANDIDATES + GAP, STOP_Y = CLIP_Y + CLIPS + GAP, ISSUE_Y = STOP_Y + STOPS + GAP
const ISSUE_R = 8, ISSUES = 2 * ISSUE_R + GAP
/** stops stay large enough to be clicked when zoomed out */
const CHIP = 18
const EDGE = 5

const C = { text: '#93a1af', grid: '#2a323b', candidate: '#1f9d55', off: '#4b5661', clip: '#1d7fd1', cut: '#e67e22', speed: '#5dade2', ele: '#a3b18a', raw: '#c0392b', select: '#f1c40f', cursor: '#ffffff' }

type Drag = { kind: 'select', from: number } | { kind: 'edge', id: string, type: 'cut' | 'candidate', edge: 't0' | 't1' } | { kind: 'pan', x: number, view: Interval }

export const Timeline = () => {
    const state = useStudio()
    const { track, points, placements, project, time, view, selection, selectedId, tool, tab, step: editing, activeId, issueId } = state
    const active = tab === 'candidates' ? project.candidates.find(c => c.id === activeId) : undefined
    // an open candidate is all there is
    const shown = <T extends Interval>(list: T[]) => active ? list.filter(i => i.t0 < active.t1 && i.t1 > active.t0) : list
    const cuts = shown(project.cuts)
    const plan = usePlan(active), issues = plan?.issues ?? []
    const TOP = ISSUE_Y + (issues.length ? ISSUES : 0)
    const [menu, setMenu] = useState<{ x: number, y: number, title: string, items: MenuItem[] }>()
    const canvas = useRef<HTMLCanvasElement>(null)
    const drag = useRef<Drag>(undefined)
    const downX = useRef(0)
    const [size, setSize] = useState({ w: 800, h: 220 })
    const [hover, setHover] = useState<{ x: number, t: number, issue?: Issue }>()

    const x = (time: number) => (time - view.t0) / (view.t1 - view.t0) * size.w
    const timeAt = (px: number) => view.t0 + px / size.w * (view.t1 - view.t0)
    const chip = (c: Cut) => {
        const a = x(c.t0), b = x(c.t1), missing = Math.max(0, CHIP - (b - a)) / 2
        return { a: a - missing, b: b + missing }
    }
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
        for (const c of active ? [active] : project.candidates) {
            const b = box(c, RULER, CANDIDATES, c.enabled || c.id === active?.id ? C.candidate : C.off)
            if (!b) continue
            label(c.name, b.a, b.w, RULER + CANDIDATES / 2)
            for (const p of c.parts) box(p, RULER + CANDIDATES - 4, 3, '#fff')
            if (c.id === active?.id) { g.strokeStyle = C.cursor; g.lineWidth = 2; g.strokeRect(b.a + 1, RULER + 1, b.w - 2, CANDIDATES - 2) }
        }
        placements.forEach((p, i) => {
            if (!shown([p]).length) return
            const b = box({ t0: p.t0, t1: p.t1 - (view.t1 - view.t0) / size.w }, CLIP_Y, CLIPS, C.clip)
            if (b) label(`#${i + 1} ${p.rec.name}`, b.a, b.w, CLIP_Y + CLIPS / 2)
        })
        g.textAlign = 'center'
        for (const r of project.sync.references) if (shown([{ t0: r.t, t1: r.t }]).length) g.fillText('📍', x(r.t), CLIP_Y + 4)
        g.textAlign = 'left'

        const speedY = TOP, eleY = TOP + chartH + GAP
        if (track) {
            const chart = (values: Float64Array, factor: number, min: number, max: number, top: number, color: string, fill: boolean) => {
                const y = (v: number) => top + chartH - 3 - (Math.min(max, Math.max(min, v)) - min) / (max - min) * (chartH - 8)
                g.beginPath()
                const n = track.dist.length
                for (let px = 0; px <= size.w; px++) {
                    const i = timeAt(px) - track.t0, k = Math.floor(i)
                    if (i < 0 || i > n - 1) continue
                    g.lineTo(px, y((values[k] + ((values[k + 1] ?? values[k]) - values[k]) * (i - k)) * factor))
                }
                g.strokeStyle = color; g.lineWidth = 1.5; g.stroke()
                if (fill) { g.lineTo(Math.min(size.w, x(track.t1)), top + chartH); g.lineTo(Math.max(0, x(track.t0)), top + chartH); g.globalAlpha = 0.18; g.fillStyle = color; g.fill(); g.globalAlpha = 1 }
                return y
            }
            let max = 1, low = Infinity, high = -Infinity
            const first = Math.max(0, Math.floor(view.t0 - track.t0)), last = Math.min(track.dist.length - 1, Math.ceil(view.t1 - track.t0))
            for (let i = first; i <= last; i++) { max = Math.max(max, track.speed[i] * 3.6); low = Math.min(low, track.ele[i]); high = Math.max(high, track.ele[i]) }
            const pad = Math.max(5, (high - low) * 0.1)
            max = Math.min(100, Math.ceil(max / 10) * 10)
            chart(track.speed, 3.6, 0, max, speedY, C.speed, true)
            const y = chart(track.ele, 1, low - pad, high + pad, eleY, C.ele, false)
            for (let px = 0; px <= size.w; px++) {
                const i = Math.round(timeAt(px) - track.t0)
                if (i < 0 || i >= track.dist.length) continue
                const top = y(track.ele[i])
                g.fillStyle = gradientColor(gradientAt(track, track.dist[i], 40)); g.globalAlpha = 0.85; g.fillRect(px, top + 1, 1, eleY + chartH - top - 1)
            }
            g.globalAlpha = 1
            for (const c of project.corrections) {
                if (c.kind !== 'climb-start' && c.kind !== 'climb-end') continue
                const px = x(c.t), dir = c.kind === 'climb-start' ? 1 : -1
                g.fillStyle = '#fff'; g.fillRect(px - 0.5, eleY, 1, chartH)
                g.beginPath(); g.moveTo(px, eleY + 2); g.lineTo(px + 9 * dir, eleY + 7); g.lineTo(px, eleY + 12); g.fill()
            }
            g.beginPath()
            const every = Math.max(1, Math.floor(points.length * (view.t1 - view.t0) / (range.t1 - range.t0) / size.w / 2))
            points.forEach((p, i) => { if (i % every === 0 && p.ele !== undefined && p.t >= view.t0 && p.t <= view.t1) g.lineTo(x(p.t), y(p.ele)) })
            g.strokeStyle = C.raw; g.globalAlpha = 0.55; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1
            g.fillStyle = C.text
            g.fillText(`${num(max)} km/h`, 6, speedY + 8)
            g.fillText(`${num(high)} m`, 6, eleY + 8); g.fillText(`${num(low)} m`, 6, eleY + chartH - 8)
        }
        for (const c of cuts) {
            if (c.enabled) { g.globalAlpha = 0.28; box(c, TOP, size.h - TOP, C.cut); g.globalAlpha = 1 }
            const { a, b } = chip(c)
            if (b < 0 || a > size.w) continue
            g.beginPath(); g.roundRect(a + 1, STOP_Y + 1, b - a - 2, STOPS - 2, 4)
            if (c.enabled) { g.fillStyle = C.cut; g.fill() }
            else { g.strokeStyle = C.cut; g.lineWidth = 1.5; g.stroke() }
            if (c.id === selectedId) { g.strokeStyle = C.cursor; g.lineWidth = 2; g.stroke() }
            g.fillStyle = c.enabled ? '#1b1207' : C.cut; g.textAlign = 'center'; g.fillText(c.enabled ? '✂' : '⏸', (a + b) / 2, STOP_Y + STOPS / 2 + 1); g.textAlign = 'left'
        }
        g.textAlign = 'center'
        // the selected one last: on top
        for (const i of [...issues].sort((a, b) => Number(a.id === issueId) - Number(b.id === issueId))) {
            const { sign, color } = STATES[i.state], px = x((i.t0 + i.t1) / 2), py = ISSUE_Y + ISSUE_R
            if (i.id === issueId) { g.globalAlpha = 0.3; box(i, TOP, size.h - TOP, color); g.globalAlpha = 1 }
            if (px < -ISSUE_R || px > size.w + ISSUE_R) continue
            g.beginPath(); g.arc(px, py, ISSUE_R - 1, 0, 2 * Math.PI)
            g.fillStyle = color; g.fill()
            g.strokeStyle = i.id === issueId ? C.cursor : '#1b2128'; g.lineWidth = 2; g.stroke()
            g.fillStyle = '#14181d'; g.font = '700 11px system-ui, sans-serif'; g.fillText(sign, px, py + 0.5); g.font = '11px system-ui, sans-serif'
        }
        g.textAlign = 'left'
        if (active) {
            g.globalAlpha = 0.6
            box({ t0: view.t0 - 1, t1: active.t0 }, CLIP_Y, size.h - CLIP_Y, '#14181d'); box({ t0: active.t1, t1: view.t1 + 1 }, CLIP_Y, size.h - CLIP_Y, '#14181d')
            g.globalAlpha = 1
        }
        if (selection) { g.globalAlpha = 0.3; box(selection, RULER, size.h - RULER, C.select); g.globalAlpha = 1 }
        g.fillStyle = C.cursor; g.fillRect(x(time) - 0.5, 0, 1.5, size.h)
    }, [track, points, placements, project, time, view, selection, selectedId, size, active, plan, issueId])

    const edgeOf = (px: number, i: Interval) => Math.abs(px - x(i.t0)) <= EDGE ? 't0' as const : Math.abs(px - x(i.t1)) <= EDGE ? 't1' as const : undefined
    const hit = (px: number, py: number): { id: string, type: 'cut' | 'candidate', chip?: boolean, edge?: 't0' | 't1' } | undefined => {
        if (tool === 'match') return undefined
        if (py >= RULER && py < RULER + CANDIDATES) {
            if (active) return editing === 'range' && edgeOf(px, active) ? { id: active.id, type: 'candidate', edge: edgeOf(px, active) } : undefined
            const list = project.candidates
            const c = list.find(c => edgeOf(px, c)) ?? list.find(c => px > x(c.t0) && px < x(c.t1))
            return c && { id: c.id, type: 'candidate', edge: edgeOf(px, c) }
        }
        if (py >= STOP_Y && py < STOP_Y + STOPS) {
            // zoomed out on a long ride they overlap: the closest one is meant
            const distance = (c: Cut) => Math.abs(px - (chip(c).a + chip(c).b) / 2)
            const c = cuts.filter(c => px >= chip(c).a && px <= chip(c).b).sort((a, b) => distance(a) - distance(b))[0]
            return c && { id: c.id, type: 'cut', chip: true, edge: x(c.t1) - x(c.t0) > 4 * EDGE ? edgeOf(px, c) : undefined }
        }
        const c = py >= TOP ? cuts.find(c => c.id === selectedId && edgeOf(px, c)) : undefined
        return c && { id: c.id, type: 'cut', edge: edgeOf(px, c) }
    }

    const issueAt = (px: number, py: number) => {
        if (tool === 'match' || py < ISSUE_Y || py >= TOP) return undefined
        const distance = (i: Issue) => Math.abs(px - x((i.t0 + i.t1) / 2))
        return issues.filter(i => distance(i) <= ISSUE_R + 2).sort((a, b) => distance(a) - distance(b))[0]
    }

    const position = (e: MouseEvent) => {
        const r = canvas.current!.getBoundingClientRect()
        return { px: e.clientX - r.left, py: e.clientY - r.top }
    }
    const down = (e: PointerEvent) => {
        // the right button (macOS: ctrl) opens a menu
        if (e.button === 2 || (e.button === 0 && e.ctrlKey)) return
        const { px, py } = position(e), target = hit(px, py)
        canvas.current!.setPointerCapture(e.pointerId)
        downX.current = px
        if (e.button === 1 || e.altKey) drag.current = { kind: 'pan', x: px, view }
        else if (target?.edge) drag.current = { kind: 'edge', id: target.id, type: target.type, edge: target.edge }
        else drag.current = { kind: 'select', from: timeAt(px) }
        useStudio.setState({ selectedId: target?.type === 'cut' ? target.id : undefined, playing: false })
    }
    const move = (e: PointerEvent) => {
        const { px, py } = position(e), at = timeAt(px), d = drag.current
        const issue = issueAt(px, py)
        setHover({ x: px, t: at, issue })
        if (!d) { const target = issue ?? hit(px, py); canvas.current!.style.cursor = tool === 'match' ? 'crosshair' : target && 'edge' in target && target.edge ? 'ew-resize' : target ? 'pointer' : 'default'; return }
        if (d.kind === 'pan') {
            const shift = (d.x - px) / size.w * (d.view.t1 - d.view.t0)
            setView({ t0: d.view.t0 + shift, t1: d.view.t1 + shift })
        }
        else if (d.kind === 'edge') {
            if (Math.abs(px - downX.current) <= 2) return
            const group = `edge-${d.id}-${d.edge}`
            if (d.type === 'candidate') { setEdge(d.id, d.edge, at, group); seek(at); return }
            const item = project.cuts.find(i => i.id === d.id)
            if (!item) return
            const value = d.edge === 't0' ? Math.min(at, item.t1 - 1) : Math.max(at, item.t0 + 1)
            updateCut(d.id, { [d.edge]: value }, group)
            seek(value)
        }
        else if (Math.abs(px - downX.current) > 4) useStudio.setState({ selection: { t0: Math.min(d.from, at), t1: Math.max(d.from, at) } })
    }
    const up = (e: PointerEvent) => {
        const { px, py } = position(e), d = drag.current
        drag.current = undefined
        endGroup()
        if (d?.kind === 'edge' && d.type === 'candidate') setView(viewRange())
        if (!d || d.kind === 'pan' || Math.abs(px - downX.current) > (d.kind === 'edge' ? 2 : 4)) return
        if (tool === 'match') { matchTime(timeAt(px)); return }
        const target = hit(px, py), issue = issueAt(px, py)
        if (issue) { showIssue(issue, false); return }
        if (target?.chip) { toggleCut(target.id); return }
        if (target?.type === 'candidate' && target.id !== active?.id) { openCandidate(target.id); return }
        seek(timeAt(px)); useStudio.setState({ selection: undefined })
    }

    const contextMenu = (e: MouseEvent) => {
        e.preventDefault()
        const { px, py } = position(e), issue = issueAt(px, py), target = hit(px, py)
        const open = (title: string, items: MenuItem[]) => setMenu({ x: e.clientX, y: e.clientY, title, items })
        if (issue) { showIssue(issue, false); open(issueText(issue), issueMenu(issue)); return }
        const cut = target?.type === 'cut' ? cuts.find(c => c.id === target.id) : undefined
        if (!cut) return
        useStudio.setState({ selectedId: cut.id, playing: false })
        const join = plan?.joins.find(j => j.key === cut.id)
        open(`${cut.source === 'stop' ? t('Stopp', 'Stop') : t('Schnitt', 'Cut')} · ${duration(cut.t1 - cut.t0)}`, [
            { label: cut.enabled ? t('Behalten', 'Keep') : t('Entfernen', 'Remove'), run: () => toggleCut(cut.id) },
            ...join ? [join.marker ? { label: t('Ohne Cut-Marker', 'Without cut marker'), run: () => setMarker(cut.id, false) } : { label: t('Mit Cut-Marker', 'With cut marker'), run: () => setMarker(cut.id, true) }] : [],
            { label: t('Im Video zeigen', 'Show in the video'), run: () => { seek(cut.t0 - 2); showRange(cut, 60) } },
            ...cut.source === 'manual' ? [{ label: t('Schnitt löschen', 'Delete the cut'), run: () => removeItem(cut.id) }] : []
        ])
    }

    const h = hover && currentSample(track, hover.t)
    const sel = selection && track && { a: currentSample(track, selection.t0)!, b: currentSample(track, selection.t1)! }

    return <section className="timeline">
        <div className="bar">
            {selection
                ? <>
                    <strong>{duration(selection.t1 - selection.t0)}{sel && ` · ${km(sel.b.dist - sel.a.dist)}`}</strong>
                    <button className="primary" onClick={() => addCut(selection)}>{t('Herausschneiden', 'Cut out')} <kbd>X</kbd></button>
                    {!active && <button onClick={() => { addCandidate(selection); useStudio.setState({ selection: undefined }) }}>{t('Als neuer Kandidat', 'As new candidate')} <kbd>S</kbd></button>}
                    {active && <button onClick={() => setStep('track')}>{t('Höhe/Geschwindigkeit korrigieren', 'Correct elevation/speed')}</button>}
                    <button className="right" onClick={() => setView(selection)}>{t('Auswahl zeigen', 'Show selection')}</button>
                </>
                : <>
                    <span className="muted">{issues.length ? t('Rechtsklick auf ! oder ✂: Lösung wählen · Klick auf ✂: Stopp entfernen oder behalten · Ziehen: Bereich wählen · Mausrad: Zoom', 'Right-click ! or ✂: choose a solution · click ✂: remove or keep a stop · drag: select a range · wheel: zoom') : track
                        ? t('✂ anklicken: Stopp entfernen oder behalten · Ziehen: Bereich wählen · Mausrad: Zoom · Umschalt+Mausrad: verschieben', 'Click ✂: remove or keep a stop · drag: select a range · wheel: zoom · shift+wheel: scroll')
                        : t('Hier erscheinen Geschwindigkeit und Höhenprofil', 'Speed and elevation will appear here')}</span>
                    <button className="right" onClick={() => setView(viewRange())}>{active ? t('Ganzen Kandidaten zeigen', 'Show whole candidate') : t('Alles zeigen', 'Show all')}</button>
                    {active && <button onClick={closeCandidate}>{t('Zur ganzen Fahrt', 'Back to the whole ride')}</button>}
                </>}
        </div>
        <div className="canvas">
            <canvas ref={canvas} style={{ width: size.w, height: size.h }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => setHover(undefined)} onContextMenu={contextMenu} />
            {hover?.issue && <span className="tip" style={{ left: Math.max(0, Math.min(size.w - 380, hover.x + 12)) }}>{issueText(hover.issue)} · {stateText(hover.issue)}</span>}
            {hover && !hover.issue && h && <span className="tip" style={{ left: Math.min(size.w - 280, hover.x + 12) }}>{clock(hover.t)} · {km(h.dist)} · {num(h.speed * 3.6)} km/h · {num(h.ele)} m · {num(gradientAt(track!, h.dist), 1)} %</span>}
        </div>
        {menu && <ContextMenu {...menu} onClose={() => setMenu(undefined)} />}
    </section>
}
