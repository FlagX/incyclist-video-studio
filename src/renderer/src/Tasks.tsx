import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import type { Issue } from '../../core/issues'
import type { Candidate, Solution } from '../../core/types'
import { duration, km, num, t } from './i18n'
import { currentSample, reopenIssue, setStep, showIssue, solveIssues, useStudio } from './store'
import { Info, type Plan } from './widgets'

export const issueText = (i: Issue) => ({
    gradient: `${t('Steigungsspitze', 'Gradient spike')} ${num(i.value)} %`,
    speed: `${t('Geschwindigkeitssprung', 'Jump in speed')} (${num(i.value)} km/h)`,
    slow: `${t('Zu langsam für Incyclist', 'Too slow for Incyclist')} (${num(i.value, 1)} km/h)`,
    gps: `${t('GPS-Lücke', 'GPS gap')} ${num(i.value)} s`,
    jump: `${t('Positionswechsel ohne Cut-Marker', 'Change of position without cut marker')} (${num(i.value)} m)`
}[i.kind])

const solutionText = (s: Solution) => ({
    smooth: t('Profil glätten', 'Smooth the profile'), limit: t('Steigung begrenzen', 'Limit the gradient'), constant: t('Konstante Steigung', 'Constant gradient'),
    linear: t('Geschwindigkeit linear machen', 'Make the speed linear'), cut: t('Herausschneiden', 'Cut out'), marker: t('Cut-Marker setzen', 'Set a cut marker'), keep: t('So lassen', 'Leave as it is')
}[s])

export const STATES = { open: { sign: '!', color: '#ff7b66' }, solved: { sign: '✓', color: '#6fd19b' }, kept: { sign: '–', color: '#93a1af' } }
export const stateText = (i: Issue) => i.state === 'open' ? `${t('Empfehlung', 'Recommended')}: ${solutionText(i.recommended)}` : `${t('Erledigt', 'Done')}: ${solutionText(i.tried.at(-1)!)}`

export interface MenuItem { label: string, hint?: string, run: () => void }

export const issueMenu = (i: Issue): MenuItem[] => [
    ...i.options.filter(s => i.state === 'open' || s !== i.tried.at(-1)).sort((a, b) => Number(b === i.recommended) - Number(a === i.recommended)).map(s => ({
        label: solutionText(s), run: () => solveIssues([i], s),
        hint: i.state === 'open' && s === i.recommended ? t('empfohlen', 'recommended') : s === 'keep' ? t('ablehnen', 'dismiss') : i.tried.includes(s) ? t('schon versucht', 'tried already') : undefined
    })),
    ...i.state === 'open' ? [] : [{ label: t('Wieder öffnen', 'Open again'), run: () => reopenIssue(i) }]
]

/** opens upwards: it belongs to the timeline at the bottom of the window */
export const ContextMenu = ({ x, y, title, items, onClose }: { x: number, y: number, title: ReactNode, items: MenuItem[], onClose: () => void }) => {
    const box = useRef<HTMLDivElement>(null)
    useEffect(() => {
        box.current!.querySelector('button')?.focus()
        const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) onClose() }
        window.addEventListener('pointerdown', outside, true)
        window.addEventListener('wheel', outside, true)
        return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('wheel', outside, true) }
    }, [])
    const key = (e: KeyboardEvent) => {
        // space and the arrow keys would control the player
        e.stopPropagation()
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
        if (e.key === 'Escape') onClose()
        if (!step) return
        e.preventDefault()
        const all = [...box.current!.querySelectorAll('button')]
        all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length].focus()
    }
    return <div className="menu" role="menu" ref={box} style={{ left: Math.min(x, window.innerWidth - 290), bottom: window.innerHeight - y }} onKeyDown={key}>
        <strong>{title}</strong>
        {items.map(i => <button key={i.label} role="menuitem" onClick={() => { i.run(); onClose() }}>{i.label}{i.hint && <small>{i.hint}</small>}</button>)}
    </div>
}

const Task = ({ issue: i, onDecide }: { issue: Issue, onDecide: (s?: Solution) => void }) => {
    const { track, issueId } = useStudio(), open = i.state === 'open', card = useRef<HTMLDivElement>(null)
    const others = i.options.filter(s => open ? s !== i.recommended && s !== 'keep' : s !== i.tried.at(-1))
    const selected = i.id === issueId
    useEffect(() => { if (selected) card.current!.scrollIntoView({ block: 'nearest' }) }, [selected])
    return <div ref={card} className={`card task ${i.state} ${selected ? 'selected' : ''}`}>
        <button className="link" onClick={() => showIssue(i)}><i style={{ background: STATES[i.state].color }}>{STATES[i.state].sign}</i><span>{issueText(i)}<small>{duration(i.t0 - track!.t0)} · {km(currentSample(track, i.t0)!.dist)}</small></span></button>
        {open && i.tried.length > 0 && <small className="warn">{t('Noch nicht behoben mit', 'Not solved yet by')}: {i.tried.map(solutionText).join(', ')}</small>}
        <small>{stateText(i)}</small>
        <div className="row wrap">
            {open && <button className="primary" onClick={() => onDecide()}>{i.recommended === 'keep' ? t('So lassen', 'Leave as it is') : t('Übernehmen', 'Accept')}</button>}
            {open && i.recommended !== 'keep' && <button onClick={() => onDecide('keep')}>{t('Ablehnen', 'Dismiss')}</button>}
            {others.length > 0 && <select aria-label={t('Andere Lösung', 'Other solution')} value="" onChange={e => onDecide(e.target.value as Solution)}><option value="">{t('Andere Lösung …', 'Other solution …')}</option>{others.map(s => <option key={s} value={s}>{solutionText(s)}</option>)}</select>}
            {!open && <button onClick={() => reopenIssue(i)}>{t('Wieder öffnen', 'Open again')}</button>}
        </div>
    </div>
}

export const TasksStep = ({ candidate: c, plan }: { candidate: Candidate, plan: Plan }) => {
    const { project: { cuts } } = useStudio(), { issues, open } = plan
    const [onlyOpen, setOnlyOpen] = useState(false)
    const stops = cuts.filter(x => x.t0 < c.t1 && x.t1 > c.t0), removed = stops.filter(x => x.enabled).length
    // goes on with the next one that is still open
    const decide = (i: Issue, solution?: Solution) => {
        const next = i.state === 'open' ? open.find(o => o.t0 > i.t0) ?? open.find(o => o !== i) : undefined
        solveIssues([i], solution)
        if (next) showIssue(next)
    }
    return <>
        {issues.length === 0
            ? <Info kind="good">{t('Keine Auffälligkeiten gefunden.', 'Nothing suspicious found.')}</Info>
            : <>
                <p><strong>{issues.length - open.length} {t('von', 'of')} {issues.length}</strong> {t('Aufgaben erledigt', 'tasks done')}</p>
                <progress value={(issues.length - open.length) / issues.length} />
                <p className="muted">{t('Automatisch gefundene Auffälligkeiten. In der Zeitleiste sind sie mit ! markiert, ein Rechtsklick darauf zeigt die Lösungen.', 'Problems that were found automatically. They are marked with ! in the timeline, a right-click there shows the solutions.')}</p>
                <div className="choice"><button className={onlyOpen ? '' : 'active'} onClick={() => setOnlyOpen(false)}>{t('Alle', 'All')} ({issues.length})</button><button className={onlyOpen ? 'active' : ''} onClick={() => setOnlyOpen(true)}>{t('Offen', 'Open')} ({open.length})</button></div>
                {(onlyOpen ? open : issues).map(i => <Task key={i.id} issue={i} onDecide={s => decide(i, s)} />)}
                {open.length > 1 && <button onClick={() => solveIssues(open)}>{t('Alle Empfehlungen übernehmen', 'Accept all recommendations')} ({open.length})</button>}
                {!open.length && <Info kind="good">{t('Alles erledigt.', 'All done.')}</Info>}
            </>}
        {stops.length > 0 && <p className="gap">{t('Stopps', 'Stops')}: {removed} {t('entfernt', 'removed')}, {stops.length - removed} {t('behalten', 'kept')} · <button className="link inline" onClick={() => setStep('stops')}>{t('ansehen', 'show')}</button></p>}
    </>
}
