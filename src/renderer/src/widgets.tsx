import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { locate, planCandidate, planRoute } from '../../core/job'
import { listIssues } from '../../core/issues'
import { findProblems } from '../../core/problems'
import type { Candidate, Interval } from '../../core/types'
import { duration, num, parseDuration } from './i18n'
import { endGroup, fullRange, useStudio } from './store'

export const Slider = ({ label, value, min, max, step = 1, unit, onChange }: { label: string, value: number, min: number, max: number, step?: number, unit: string, onChange: (v: number) => void }) =>
    <label className="slider"><span>{label}<b>{num(value, step < 1 ? 1 : 0)} {unit}</b></span>
        <input type="range" {...{ value, min, max, step }} onChange={e => onChange(Number(e.target.value))} onPointerUp={endGroup} /></label>

export const Info = ({ children, kind = 'info' }: { children: ReactNode, kind?: 'info' | 'warn' | 'good' }) => <div className={`info ${kind}`}>{children}</div>

/** time since the start of the ride, or since `zero`, as text that can be edited */
export const TimeInput = ({ value, label, zero, onChange }: { value: number, label: string, zero?: number, onChange: (t: number) => void }) => {
    const start = zero ?? fullRange().t0, [text, setText] = useState<string>()
    const apply = () => {
        const seconds = text === undefined ? undefined : parseDuration(text)
        if (seconds !== undefined) onChange(start + seconds)
        setText(undefined)
    }
    return <input className="time" aria-label={label} title={`${label} (h:mm:ss)`} value={text ?? duration(value - start)} onFocus={e => e.target.select()}
        onChange={e => setText(e.target.value)} onBlur={apply} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}

/** the same calculation as in the export */
export const usePlan = (range: Interval | undefined) => {
    const { track, placements, project } = useStudio(), { cuts, markers, corrections, decisions, exportSettings: { fps } } = project
    const plan = useMemo(() => {
        if (!track || !range) return undefined
        const plan = planCandidate(range, { cuts, markers, exportSettings: { fps } }, placements, track)
        return { ...plan, route: planRoute(plan, track), problems: findProblems(track, plan.kept, plan.joins) }
    }, [track, placements, cuts, markers, fps, range?.t0, range?.t1])
    return useMemo(() => {
        if (!plan || !range) return undefined
        const issues = listIssues(plan.problems, { corrections, cuts, markers, decisions }, range)
        return { ...plan, issues, open: issues.filter(i => i.state === 'open') }
    }, [plan, corrections, cuts, markers, decisions, range?.t0, range?.t1])
}
export type Plan = NonNullable<ReturnType<typeof usePlan>>

export const useThumbnail = (c: Candidate) => {
    const { placements } = useStudio()
    const [picture, setPicture] = useState<string>(), [failed, setFailed] = useState(false)
    const at = locate(placements, c.previewT)
    const file = c.previewImage ?? at?.chapter.path, time = c.previewImage ? 0 : at?.time
    useEffect(() => {
        setFailed(false)
        if (!file || time === undefined) { setPicture(undefined); return }
        let active = true
        const timer = setTimeout(() => window.studio.thumbnail(file, time).then(p => { if (active) setPicture(p) }, () => { if (active) { setPicture(undefined); setFailed(true) } }), 300)
        return () => { active = false; clearTimeout(timer) }
    }, [file, time])
    /** `lost`: the image file that the user has chosen is missing or damaged */
    return { picture, lost: failed && !!c.previewImage }
}
