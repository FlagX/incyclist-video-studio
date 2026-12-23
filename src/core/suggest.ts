import { mergeIntervals, intersect, subtract, totalLength } from './intervals'
import type { Placement } from './sync'
import { type RideTrack, sampleTrack } from './track'
import type { Candidate, Cut, Interval, StopSettings } from './types'

const KMH = 3.6
/** the slow phase before and after a stop is not extended any further than this, seconds */
const MAX_EXTEND = 20
/** pieces between two stops shorter than this (seconds) are not worth keeping */
const MIN_KEEP = 6
/** larger jumps on the road (metres) end a candidate */
const MAX_JUMP = 150
const MIN_LENGTH = 1000
/** from this distance on Incyclist has to know about a cut, otherwise it would show a very high speed there */
export const MARKER_DISTANCE = 3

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
        .filter(stop => totalLength(intersect(mergeIntervals(coverage), stop)) >= 1)
        .map(i => ({ ...i, id: newId(), source: 'stop' as const, enabled: true }))
}

/** A new search keeps everything the user has decided */
export const mergeCuts = (old: Cut[], found: Cut[]): Cut[] => {
    const same = (a: Interval, b: Interval) => Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0) > 0
    const mine = old.filter(c => c.source === 'manual' || c.edited)
    const rest = found.filter(f => !mine.some(c => c.source === 'stop' && same(c, f))).map(f => {
        const known = old.find(c => c.source === 'stop' && same(c, f))
        return known ? { ...f, id: known.id, enabled: known.enabled } : f
    })
    return [...mine, ...rest].sort((a, b) => a.t0 - b.t0)
}

/** What remains of a range: filmed and not cut */
export const keptIntervals = (range: Interval, coverage: Interval[], cuts: Cut[]): Interval[] =>
    subtract(intersect(mergeIntervals(coverage), range), cuts.filter(c => c.enabled)).filter(i => i.t1 - i.t0 >= 1)

/** A place at which the video continues somewhere else on the road */
export interface Join extends Interval {
    /** id of the cut, or of the recording that starts here */
    key: string
    kind: 'cut' | 'off'
    /** metres on the road that are skipped */
    distance: number
    /** written to the XML as <cut> */
    marker: boolean
}

export const findJoins = (kept: Interval[], track: RideTrack, placements: Placement[], cuts: Cut[], markers: Record<string, boolean>): Join[] =>
    kept.slice(1).map((k, i) => {
        const t0 = kept[i].t1, t1 = k.t0
        const cut = cuts.find(c => c.enabled && c.t0 < t1 + 0.01 && c.t1 > t0 - 0.01)
        const key = cut?.id ?? `off:${placements.find(p => Math.abs(p.t0 - t1) < 0.01)?.rec.id ?? Math.round(t1)}`
        const distance = sampleTrack(track, t1).dist - sampleTrack(track, t0).dist
        return { t0, t1, key, kind: cut ? 'cut' as const : 'off' as const, distance, marker: markers[key] ?? distance >= MARKER_DISTANCE }
    })

export const newCandidate = (range: Interval, name: string, country: string): Candidate => ({
    id: newId(), name, t0: range.t0, t1: range.t1, enabled: true, country, description: '', previewT: range.t0 + Math.min(10, (range.t1 - range.t0) / 2), parts: []
})

/** every candidate is followed by the next one */
export const chain = (list: Candidate[]): Candidate[] => list.map((c, i) => ({ ...c, next: list[i + 1]?.id }))

/** Continuous rides, split wherever the camera was off while riding on */
export const suggestCandidates = (track: RideTrack, coverage: Interval[], cuts: Cut[], name: string, countryAt: (t: number) => string = () => ''): Candidate[] => {
    const kept = keptIntervals({ t0: track.t0, t1: track.t1 }, coverage, cuts)
    const groups: Interval[][] = []
    for (const [i, k] of kept.entries()) {
        const jump = i ? sampleTrack(track, k.t0).dist - sampleTrack(track, kept[i - 1].t1).dist : Infinity
        if (jump > MAX_JUMP) groups.push([])
        groups.at(-1)!.push(k)
    }
    const length = (g: Interval[]) => g.reduce((sum, i) => sum + sampleTrack(track, i.t1).dist - sampleTrack(track, i.t0).dist, 0)
    return chain(groups.filter(g => length(g) >= MIN_LENGTH).map((g, i, all) => ({
        ...newCandidate({ t0: g[0].t0, t1: g.at(-1)!.t1 }, all.length > 1 ? `${name} ${i + 1}` : name, countryAt(g[0].t0)),
        previewT: g[0].t0 + Math.min(10, totalLength(g) / 2)
    })))
}
