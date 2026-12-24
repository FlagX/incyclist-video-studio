import { intersect } from './intervals'
import { type Join, MARKER_DISTANCE } from './suggest'
import { gradientAt, type RideTrack } from './track'
import type { Interval, ProblemKind } from './types'

export interface Problem extends Interval {
    id: string
    kind: ProblemKind
    /** percent, km/h or metres */
    value: number
    /** gradient: what is plausible there, percent */
    limit?: number
    /** jump: key of the join */
    marker?: string
}

/** a gradient differs from the road around it by this much (percent): elevation error */
const GRADIENT_SPIKE = 7
/** m/s²: nobody accelerates or brakes like this */
const MAX_ACCELERATION = 2, MAX_BRAKING = 3.5
/** Incyclist does not play videos of slower rides (km/h) */
const MIN_SPEED = 5
/** seconds before and after a problem that a correction needs. Closer ones are one problem, so that two never overlap. */
const GRADIENT_MARGIN = 12, SPEED_MARGIN = 6

const runs = (n: number, test: (i: number) => boolean, maxGap: number): [number, number][] => {
    const res: [number, number][] = []
    for (let i = 0; i < n; i++) {
        if (!test(i)) continue
        const last = res.at(-1)
        if (last && i - last[1] <= maxGap) last[1] = i
        else res.push([i, i])
    }
    return res
}

/** What would look wrong when riding the video */
export const findProblems = (track: RideTrack, kept: Interval[], joins: Join[]): Problem[] => {
    const { t0, speed, dist } = track, n = speed.length
    const visible = new Uint8Array(n)
    for (const k of kept) visible.fill(1, Math.max(0, Math.ceil(k.t0 - t0)), Math.max(0, Math.floor(k.t1 - t0) + 1))
    const problems: Omit<Problem, 'id'>[] = []
    const range = (a: number, b: number, margin: number): Interval => ({ t0: t0 + Math.max(0, a - margin), t1: t0 + Math.min(n - 1, b + margin) })
    const strongest = (a: number, b: number, value: (i: number) => number) => {
        let max = 0
        for (let i = a; i <= b; i++) if (Math.abs(value(i)) > Math.abs(max)) max = value(i)
        return max
    }

    const gradient = Float64Array.from({ length: n }, (_, i) => visible[i] ? gradientAt(track, dist[i], 20) : 0)
    for (const [a, b] of runs(n, i => !!visible[i] && Math.abs(gradient[i] - gradientAt(track, dist[i], 200)) > GRADIENT_SPIKE, 2 * GRADIENT_MARGIN)) {
        const limit = Math.ceil(Math.abs(strongest(a, b, i => gradientAt(track, dist[i], 200)))) + 3
        problems.push({ ...range(a, b, GRADIENT_MARGIN), kind: 'gradient', value: strongest(a, b, i => gradient[i]), limit })
    }

    const acceleration = (i: number) => (speed[Math.min(n - 1, i + 1)] - speed[Math.max(0, i - 1)]) / 2
    for (const [a, b] of runs(n, i => !!visible[i] && (acceleration(i) > MAX_ACCELERATION || acceleration(i) < -MAX_BRAKING), 2 * SPEED_MARGIN))
        problems.push({ ...range(a, b, SPEED_MARGIN), kind: 'speed', value: strongest(a, b, i => speed[i] * 3.6) })

    for (const [a, b] of runs(n, i => !!visible[i] && speed[i] * 3.6 < MIN_SPEED, 3)) {
        if (b - a < 3) continue
        problems.push({ ...range(a, b, 1), kind: 'slow', value: speed[(a + b) >> 1] * 3.6 })
    }

    for (const gap of track.gaps.filter(g => intersect(kept, g).length)) problems.push({ ...gap, kind: 'gps', value: gap.t1 - gap.t0 })
    for (const j of joins.filter(j => !j.marker && j.distance >= MARKER_DISTANCE)) problems.push({ t0: j.t0, t1: j.t1, kind: 'jump', value: j.distance, marker: j.key })

    return problems.sort((a, b) => a.t0 - b.t0).map(p => ({ ...p, id: `${p.kind}-${Math.round(p.t0)}` }))
}
