import type { Cut, Interval, Segment, StopSettings } from './types'
import { intersect, mergeIntervals, subtract, totalLength } from './intervals'
import { type RideTrack, sampleTrack } from './track'

const KMH = 3.6
/** the slow phase before and after a stop is not extended any further than this, seconds */
const MAX_EXTEND = 20
/** pieces between two stops shorter than this (seconds) are not worth keeping */
const MIN_KEEP = 6
/** larger jumps on the road (metres) end a segment: they would be visible in the video */
const MAX_JUMP = 150
const MIN_SEGMENT = 1000

export const newId = (): string => globalThis.crypto.randomUUID()

/** Finds the times at which the bike stands, including slowing down and accelerating */
export const suggestCuts = (track: RideTrack, coverage: Interval[], s: StopSettings): Cut[] => {
    const stops: Interval[] = []
    const { speed, t0 } = track
    for (let i = 0; i < speed.length; i++) {
        if (speed[i] * KMH >= s.stopSpeed) continue
        let end = i
        while (end + 1 < speed.length && speed[end + 1] * KMH < s.stopSpeed) end++
        if (end - i + 1 >= s.minDuration) {
            let a = i, b = end
            while (a > 0 && i - a < MAX_EXTEND && speed[a] * KMH < s.slowSpeed) a--
            while (b < speed.length - 1 && b - end < MAX_EXTEND && speed[b] * KMH < s.slowSpeed) b++
            stops.push({ t0: t0 + a, t1: t0 + b })
        }
        i = end
    }
    return mergeIntervals(stops, MIN_KEEP)
        .flatMap(stop => {
            const visible = coverage.flatMap(c => intersect([stop], c))
            return visible.length ? [{ t0: visible[0].t0, t1: visible.at(-1)!.t1 }] : []
        })
        .map(i => ({ ...i, id: newId(), source: 'stop' as const, enabled: true }))
}

/** What remains of a range: filmed and not cut */
export const keptIntervals = (range: Interval, coverage: Interval[], cuts: Cut[]): Interval[] =>
    subtract(intersect(mergeIntervals(coverage), range), cuts.filter(c => c.enabled)).filter(i => i.t1 - i.t0 >= 1)

export interface Jump { t0: number, t1: number, /** metres on the road that are skipped */ distance: number }

/** Places at which the video jumps to a different position on the road */
export const findJumps = (kept: Interval[], track: RideTrack, min = MAX_JUMP): Jump[] =>
    kept.slice(1).map((k, i) => ({
        t0: kept[i].t1, t1: k.t0, distance: sampleTrack(track, k.t0).dist - sampleTrack(track, kept[i].t1).dist
    })).filter(j => j.distance > min)

/** Continuous rides, split wherever the camera was off while riding on */
export const suggestSegments = (track: RideTrack, coverage: Interval[], cuts: Cut[], name: string): Segment[] => {
    const kept = keptIntervals({ t0: track.t0, t1: track.t1 }, coverage, cuts)
    const jumps = new Set(findJumps(kept, track).map(j => j.t1))
    const groups: Interval[][] = []
    for (const k of kept) {
        if (!groups.length || jumps.has(k.t0)) groups.push([])
        groups.at(-1)!.push(k)
    }
    const length = (g: Interval[]) => g.reduce((sum, i) => sum + sampleTrack(track, i.t1).dist - sampleTrack(track, i.t0).dist, 0)
    return groups.filter(g => length(g) >= MIN_SEGMENT).map((g, i, all) => ({
        id: newId(),
        name: all.length > 1 ? `${name} ${i + 1}` : name,
        t0: g[0].t0, t1: g.at(-1)!.t1,
        previewT: g[0].t0 + Math.min(10, totalLength(g) / 2),
        enabled: true
    }))
}
