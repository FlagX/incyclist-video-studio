import type { Problem } from './problems'
import type { Correction, Decision, Interval, ProblemKind, Project, Solution } from './types'
import { newId } from './suggest'

/** What can be done about a problem, the recommended solution first. Leaving it as it is ("keep") is always possible. */
const SOLUTIONS: Record<ProblemKind, Solution[]> = {
    gradient: ['smooth', 'limit', 'constant', 'cut'],
    speed: ['linear', 'cut'],
    slow: ['cut'],
    // the position in between is unknown, a straight line is used already
    gps: ['keep', 'cut'],
    jump: ['marker']
}

/** An entry of the task list: a problem that is there now, or one that has been dealt with */
export interface Issue extends Problem {
    state: 'open' | 'solved' | 'kept'
    recommended: Solution
    options: Solution[]
    /** open: these were not enough. Otherwise the last one is the chosen solution. */
    tried: Solution[]
    decision?: Decision
}

type Changes = Pick<Project, 'corrections' | 'cuts' | 'markers' | 'decisions'>

const overlaps = (a: Interval, b: Interval) => a.t0 < b.t1 && a.t1 > b.t0
const isKept = (d: Decision) => d.solutions.at(-1) === 'keep'
/** a decision is void as soon as the user removes what it has created, e.g. in the list of corrections or with undo */
const isValid = (d: Decision, p: Changes) => isKept(d)
    || d.created.some(id => p.corrections.some(c => c.id === id) || p.cuts.some(c => c.id === id && c.enabled) || p.markers[id])

/** Combines what is found now with what the user has decided */
export const listIssues = (found: Problem[], project: Changes, range: Interval): Issue[] => {
    const decisions = project.decisions.filter(d => overlaps(d, range) && isValid(d, project))
    const same = (d: Decision, p: Problem) => d.kind === p.kind && overlaps(d, p)
    const issue = (p: Problem, state: Issue['state'], decision?: Decision): Issue => {
        const tried = decision?.solutions ?? [], all = SOLUTIONS[p.kind]
        return { ...p, state, tried, decision, recommended: all.find(s => !tried.includes(s)) ?? 'keep', options: [...all.filter(s => s !== 'keep'), 'keep'] }
    }
    return [
        ...found.flatMap(p => {
            const decision = decisions.find(d => same(d, p))
            return decision && isKept(decision) ? [] : [issue(p, 'open', decision)]
        }),
        ...decisions.filter(d => isKept(d) || !found.some(p => same(d, p)))
            .map(d => issue({ id: d.id, kind: d.kind, t0: d.t0, t1: d.t1, value: d.value }, isKept(d) ? 'kept' : 'solved', d))
    ].sort((a, b) => a.t0 - b.t0)
}

/** Takes back everything that was done about an issue */
export const reopen = ({ corrections, cuts, markers, decisions }: Changes, { decision }: Issue): Changes => {
    const created = decision?.created ?? []
    return {
        corrections: corrections.filter(c => !created.includes(c.id)), cuts: cuts.filter(c => !created.includes(c.id)),
        markers: Object.fromEntries(Object.entries(markers).filter(([key]) => !created.includes(key))),
        decisions: decisions.filter(d => d.id !== decision?.id)
    }
}

/** Applies a solution. One that was not enough stays and the new one is added, a chosen one is replaced. */
export const solve = (project: Changes, issue: Issue, solution: Solution): Changes => {
    const more = issue.state === 'open'
    const { corrections, cuts, markers, decisions } = more ? project : reopen(project, issue)
    const { kind, value } = issue, before = more ? issue.decision : undefined
    const id = newId(), range = { t0: issue.t0, t1: issue.t1 }
    const correction = ({
        smooth: { id, kind: 'ele-smooth', ...range, length: 200 }, limit: { id, kind: 'ele-limit', ...range, max: issue.limit ?? 10 },
        constant: { id, kind: 'ele-linear', ...range }, linear: { id, kind: 'speed-linear', ...range }
    } as Partial<Record<Solution, Correction>>)[solution]
    const created = solution === 'keep' ? [] : [solution === 'marker' ? issue.marker! : id]
    const decision: Decision = {
        id: before?.id ?? newId(), kind, value: before?.value ?? value, t0: Math.min(range.t0, before?.t0 ?? Infinity), t1: Math.max(range.t1, before?.t1 ?? -Infinity),
        solutions: [...before?.solutions ?? [], solution], created: [...before?.created ?? [], ...created]
    }
    return {
        corrections: correction ? [...corrections, correction] : corrections,
        cuts: solution === 'cut' ? [...cuts, { id, ...range, source: 'manual' as const, enabled: true }].sort((a, b) => a.t0 - b.t0) : cuts,
        markers: solution === 'marker' ? { ...markers, [issue.marker!]: true } : markers,
        decisions: [...decisions.filter(d => d.id !== decision.id), decision]
    }
}
