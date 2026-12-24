import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react'
import type { Join } from '../../core/suggest'
import type { Cut } from '../../core/types'
import { duration, t } from './i18n'
import { activeCandidate, endHere, type MenuItem, removeItem, seek, setMarker, showRange, sinceZero, splitCandidate, startHere, toggleCut, useStudio } from './store'

/** For a place of the ride. `current`: it is the picture that is visible already */
const placeItems = (time: number, current: boolean): MenuItem[] => {
    const { tab, started } = useStudio.getState(), c = activeCandidate()
    const show = current ? [] : [{ label: t('Bild an dieser Stelle zeigen', 'Show the picture of this place'), run: () => seek(time, true) }]
    if (tab !== 'candidates') return show
    return [
        { label: t('Video hier starten', 'Start video here'), run: () => startHere(time) },
        { label: t('Video hier beenden', 'End video here'), disabled: !c && started === undefined, hint: !c && started === undefined ? t('zuerst starten', 'start it first') : undefined, run: () => endHere(time) },
        ...c ? [{ label: t('Hier teilen', 'Split here'), disabled: time < c.t0 + 10 || time > c.t1 - 10, run: () => { seek(time); splitCandidate(c.id) } }] : [],
        ...show
    ]
}

const open = (e: { clientX: number, clientY: number }, title: string, items: MenuItem[]) => {
    // a click in these modes means something else
    if (useStudio.getState().tool !== 'select' || !items.length) return
    useStudio.setState({ menu: { x: e.clientX, y: e.clientY, title, items }, playing: false })
}
export const openMenu = open
export const openPlaceMenu = (e: { clientX: number, clientY: number }, time: number, current = false) => open(e, sinceZero(time), placeItems(time, current))

export const openCutMenu = (e: { clientX: number, clientY: number }, cut: Cut, join?: Join) => {
    if (useStudio.getState().tool !== 'select') return
    useStudio.setState({ selectedId: cut.id })
    open(e, `${cut.source === 'stop' ? t('Stopp', 'Stop') : t('Schnitt', 'Cut')} · ${duration(cut.t1 - cut.t0)}`, [
        { label: cut.enabled ? t('Behalten', 'Keep') : t('Entfernen', 'Remove'), run: () => toggleCut(cut.id) },
        ...join ? [join.marker ? { label: t('Ohne Cut-Marker', 'Without cut marker'), run: () => setMarker(cut.id, false) } : { label: t('Mit Cut-Marker', 'With cut marker'), run: () => setMarker(cut.id, true) }] : [],
        { label: t('Bild zeigen', 'Show the picture'), run: () => { seek(cut.t0 - 2); showRange(cut, 60) } },
        ...cut.source === 'manual' ? [{ label: t('Schnitt löschen', 'Delete the cut'), run: () => removeItem(cut.id) }] : []
    ])
}

export const ContextMenu = ({ x, y, title, items }: { x: number, y: number, title: ReactNode, items: MenuItem[] }) => {
    const box = useRef<HTMLDivElement>(null)
    const close = () => useStudio.setState({ menu: undefined })
    useEffect(() => {
        const before = document.activeElement as HTMLElement | null
        box.current!.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
        const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) close() }
        window.addEventListener('pointerdown', outside, true)
        window.addEventListener('wheel', outside, true)
        return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('wheel', outside, true); before?.focus() }
    }, [])
    const key = (e: KeyboardEvent) => {
        // space and the arrow keys would control the player
        e.stopPropagation()
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
        if (e.key === 'Escape') close()
        if (!step) return
        e.preventDefault()
        const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
        all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus()
    }
    // towards the middle of the window: there is always enough space
    const vertical = y > window.innerHeight / 2 ? { bottom: window.innerHeight - y } : { top: y }
    return <div className="menu" role="menu" ref={box} style={{ left: Math.min(x, window.innerWidth - 290), ...vertical }} onKeyDown={key}>
        <strong>{title}</strong>
        {items.map(i => <button key={i.label} role="menuitem" disabled={i.disabled} onClick={() => { close(); i.run() }}>{i.label}{i.hint && <small>{i.hint}</small>}</button>)}
    </div>
}
