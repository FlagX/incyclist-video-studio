import { describe, expect, test } from 'vitest'
import { groupChapters, lrvNames, parseGoProName } from '../src/core/chapters'
import { distanceBetween } from '../src/core/geo'
import { parseGpx } from '../src/core/gpx'
import { subtract } from '../src/core/intervals'
import { planCandidate, planRoute } from '../src/core/job'
import { listIssues, reopen, solve } from '../src/core/issues'
import { BUILT_IN, readPresets, readSettings, sameSettings, STANDARD } from '../src/core/presets'
import { findProblems } from '../src/core/problems'
import { cutTime, fileBase, fileBases, outputFps, toRouteGpx } from '../src/core/route'
import { estimateSize, neededSpace, projectedSize, remainingSeconds, sumSizes } from '../src/core/size'
import { findJoins, keptIntervals, mergeCuts, newCandidate, removedByCuts, replaceSuggestions, suggestCandidates, suggestCuts } from '../src/core/suggest'
import { autoSync, isCertain, placeRecordings, withReference } from '../src/core/sync'
import { buildTrack, gradientAt, markClimb, nearestTime, sampleTrack } from '../src/core/track'
import { type Correction, defaultProject, readProject, type Recording } from '../src/core/types'
// @ts-expect-error plain JavaScript, shared with the generator script
import { gpxOf, LIGHTS, recordGps, simulate } from '../scripts/ride-model.mjs'

const settings = defaultProject()
const ride = simulate()
const points = parseGpx(gpxOf(recordGps(ride))).points
const track = buildTrack(points, settings.track)

const recordings = (clock: number, values?: (t: number) => number): Recording[] => ride.clips.map((c: any, i: number) => ({
    id: `r${i}`, name: `r${i}`, duration: c.t1 - c.t0, created: Math.floor(c.t0 + clock),
    chapters: [{ path: `GH01004${i}.MP4`, start: 0, duration: c.t1 - c.t0, fps: 59.94, width: 3840, height: 2160, codec: 'hvc1' }],
    motion: values && { source: 'accelerometer', values: Array.from({ length: Math.floor(c.t1 - c.t0) }, (_, k) => values(c.t0 + k + 0.5)) }
}))
const vibration = (t: number) => (ride.at(t).v > 0.3 ? 5 + 3 * Math.sin(t * 12.9) ** 2 : 0.6 + 0.5 * Math.sin(t * 7.7) ** 2)

describe('track', () => {
    test('repairs distance, elevation and outliers of the GPS recording', () => {
        const moved = ride.at(points.at(-1)!.t).s
        expect(track.stats.rawDistance / moved).toBeGreaterThan(1.2)
        expect(track.stats.distance / moved).toBeGreaterThan(0.97)
        expect(track.stats.distance / moved).toBeLessThan(1.03)
        expect(track.stats.outliers).toBeGreaterThanOrEqual(5)

        let worst = 0
        for (let t = track.t0 + 5; t < track.t1 - 5; t++) worst = Math.max(worst, distanceBetween(sampleTrack(track, t), ride.at(t)))
        expect(worst).toBeLessThan(25)
        const trueAscent = Array.from({ length: 700 }, (_, i) => ride.at(track.t0 + (track.t1 - track.t0) * i / 699).ele)
            .reduce((s: number, e: number, i: number, a: number[]) => s + (i ? Math.max(0, e - a[i - 1]) : 0), 0)
        expect(track.stats.rawAscent / trueAscent).toBeGreaterThan(2)
        expect(Math.abs(track.stats.ascent / trueAscent - 1)).toBeLessThan(0.25)
    })

    test('distances never decrease and gradients are rideable', () => {
        for (let i = 1; i < track.dist.length; i++) expect(track.dist[i]).toBeGreaterThanOrEqual(track.dist[i - 1])
        for (let i = 20; i < track.dist.length; i++) {
            const d = track.dist[i] - track.dist[i - 20]
            if (d > 40) expect(Math.abs(track.ele[i] - track.ele[i - 20]) / d).toBeLessThan(0.2)
        }
    })

    test('bridges long gaps by a straight line', () => {
        const paused = buildTrack(points.filter(p => p.t < track.t0 + 300 || p.t > track.t0 + 400), settings.track)
        expect(paused.gaps).toHaveLength(1)
        expect(paused.stats.distance).toBeGreaterThan(track.stats.distance * 0.9)
    })

    test('applies corrections', () => {
        const t = track.t0 + 200
        const before = sampleTrack(track, t)
        const moved = buildTrack(points, settings.track, [{ id: '1', kind: 'move', t, radius: 20, east: 30, north: 0 }])
        expect(distanceBetween(before, sampleTrack(moved, t))).toBeCloseTo(30, 0)
        expect(distanceBetween(sampleTrack(track, t + 40), sampleTrack(moved, t + 40))).toBeLessThan(0.01)

        const flat = buildTrack(points, settings.track, [{ id: '2', kind: 'ele-linear', t0: t, t1: t + 60 }])
        const [a, m, b] = [t, t + 30, t + 60].map(x => sampleTrack(flat, x))
        expect((m.ele - a.ele) / (m.dist - a.dist)).toBeCloseTo((b.ele - a.ele) / (b.dist - a.dist), 2)

        const raised = buildTrack(points, settings.track, [{ id: '3', kind: 'ele-shift', t0: t, t1: t + 60, delta: 10 }])
        expect(Math.max(...[...raised.ele].map((e, i) => e - track.ele[i]))).toBeCloseTo(10, 0)
    })

    test('speed changes evenly in a corrected range, nothing moves outside of it', () => {
        const t0 = track.t0 + 200, t1 = t0 + 60
        const even = buildTrack(points, settings.track, [{ id: '4', kind: 'speed-linear', t0, t1 }])
        const speeds = Array.from({ length: 50 }, (_, i) => sampleTrack(even, t0 + 5 + i).speed)
        const steps = speeds.slice(1).map((v, i) => v - speeds[i])
        const mean = steps.reduce((s, v) => s + v, 0) / steps.length
        expect(Math.max(...steps.map(s => Math.abs(s - mean)))).toBeLessThan(0.08)
        for (const t of [t0 - 20, t0, t1, t1 + 100]) expect(distanceBetween(sampleTrack(track, t), sampleTrack(even, t))).toBeLessThan(0.5)
        expect(even.stats.distance).toBeCloseTo(track.stats.distance, -1)
    })

    /** straight road with a constant speed of 5 m/s: flat, a climb of 8 % from 1000 m to 1500 m, flat */
    const climb = (d: number) => 100 + Math.min(500, Math.max(0, d - 1000)) * 0.08
    const hill = Array.from({ length: 501 }, (_, t) => ({ t: 1000 + t, lat: 50 + t * 5 / 111195.08, lng: 8, ele: climb(t * 5) }))
    const bends = (corrections: Correction[]) => {
        const tr = buildTrack(hill, { ...settings.track, eleSmoothing: 30 }, corrections)
        const steep = Array.from({ length: 250 }, (_, i) => i * 10).filter(d => gradientAt(tr, d, 20) > 4)
        return { tr, from: steep[0], to: steep.at(-1)!, max: Math.max(...steep.map(d => gradientAt(tr, d))) }
    }

    test('a marked start and end move the climb exactly between them', () => {
        const plain = bends([])
        expect(plain.from).toBeCloseTo(1000, -1.4)
        expect(plain.to).toBeCloseTo(1500, -1.4)
        // seen in the video: starts at 1100 m, ends at 1460 m
        const start = { ...markClimb(plain.tr, [], 1000 + 220, 'start')!, id: 'a' } as Correction
        const first = bends([start])
        expect(Math.abs(first.from - 1100)).toBeLessThanOrEqual(20)
        expect(Math.abs(first.to - 1500)).toBeLessThanOrEqual(20)
        const end = { ...markClimb(first.tr, [start], 1000 + 292, 'end')!, id: 'b' } as Correction
        const both = bends([start, end])
        expect(Math.abs(both.from - 1100)).toBeLessThanOrEqual(20)
        expect(Math.abs(both.to - 1460)).toBeLessThanOrEqual(20)
        expect(sampleTrack(both.tr, 1400).ele - sampleTrack(both.tr, 1100).ele).toBeCloseTo(40, 0)
        // nothing to mark on a flat road
        expect(markClimb(plain.tr, [], 1000 + 20, 'start')).toBeUndefined()
    })

    test('gradients are limited and smoothed within a range only', () => {
        const range = { t0: 1000 + 160, t1: 1000 + 340 }
        const limited = bends([{ id: 'l', kind: 'ele-limit', ...range, max: 6 }])
        expect(limited.max).toBeLessThan(6.2)
        const smooth = bends([{ id: 's', kind: 'ele-smooth', ...range, length: 600 }])
        expect(smooth.max).toBeLessThan(7.5)
        for (const { tr } of [limited, smooth]) for (const t of [1000 + 100, 1000 + 400]) expect(sampleTrack(tr, t).ele).toBeCloseTo(sampleTrack(bends([]).tr, t).ele, 1)
        // steeper on average than the limit: even gradient instead of a wall
        expect(bends([{ id: 'l', kind: 'ele-limit', t0: 1200, t1: 1300, max: 2 }]).max).toBeLessThan(9)
    })

    test('combines barometer and terrain model', () => {
        const terrain = Array.from(track.lat, (_, i) => ({ t: track.t0 + i, ele: ride.at(track.t0 + i).ele }))
        const errorOf = (tr: typeof track) => Math.max(...Array.from(tr.ele, (e, i) => Math.abs(e - ride.at(tr.t0 + i).ele)))
        const combined = buildTrack(points, { ...settings.track, eleSource: 'combined' }, [], terrain)
        expect(errorOf(combined)).toBeLessThan(errorOf(track))
    })

    test('finds the time for a position', () => {
        const p = sampleTrack(track, track.t0 + 500)
        expect(Math.abs(nearestTime(track, p.lat, p.lng) - track.t0 - 500)).toBeLessThan(3)
    })
})

describe('sync', () => {
    const clock = 2 * 3600 + 37

    test('finds clock error and time zone from the motion of the camera', () => {
        const res = autoSync(recordings(clock, vibration), track, () => 2 * 3600)
        expect(res.method).toBe('motion')
        expect(Math.abs(res.sync.clockOffset + clock)).toBeLessThan(1.5)
    })

    test('works if the clock of the camera was never set', () => {
        const res = autoSync(recordings(-330_000_000, vibration), track, () => 0)
        expect(res.method).toBe('motion')
        expect(Math.abs(res.sync.clockOffset - 330_000_000)).toBeLessThan(1.5)
    })

    test('finds a clock that is wrong by an hour although the video would fit there as well', () => {
        // a long ride: the test ride and before it 90 min on another road, with other stops
        const before = Array.from({ length: 5400 }, (_, i) => ({ t: points[0].t - 5400 + i, lat: points[0].lat - Math.max(0, 5400 - i - (i % 700 < 40 ? i % 700 : 40)) * 6 / 111195, lng: points[0].lng, ele: 200 }))
        const long = buildTrack([...before, ...points], settings.track)
        const res = autoSync(recordings(3600, vibration), long, () => 7200)
        expect(res.method).toBe('motion')
        expect(Math.abs(res.sync.clockOffset + 3600)).toBeLessThan(1.5)
    })

    test('a reference point places its recording and the others with the same clock error', () => {
        const recs = recordings(clock)
        const auto = { ...autoSync(recs.map(r => ({ ...r, motion: undefined })), track, () => 7200).sync, nudge: 3 }
        expect(Math.abs(placeRecordings(recs, auto)[0].t0 - ride.clips[0].t0)).toBeGreaterThan(30)
        // the picture 100 s after the start of the first recording has been found on the map
        const sync = withReference(auto, { recId: 'r0', at: 100, t: ride.clips[0].t0 + 100 })
        placeRecordings(recs, sync).forEach((p, i) => expect(Math.abs(p.t0 - ride.clips[i].t0)).toBeLessThan(1.1))
        // a second one for the other recording does not change the first
        const both = withReference(sync, { recId: 'r1', at: 10, t: ride.clips[1].t0 + 15 })
        const [a, b] = placeRecordings(recs, both)
        expect(a.t0).toBeCloseTo(ride.clips[0].t0, 5)
        expect(b.t0).toBeCloseTo(ride.clips[1].t0 + 5, 5)
        expect(withReference(both, { recId: 'r1', at: 10, t: 1 }).references).toHaveLength(2)
    })

    test('falls back to the clock, with low confidence', () => {
        const res = autoSync(recordings(2 * 3600), track, () => 2 * 3600)
        expect(res).toMatchObject({ method: 'clock', sync: { clockOffset: -7200 } })
        expect(res.confidence).toBeLessThan(0.5)
    })

    test('uses the GPS of the camera and corrects the delay', () => {
        const recs = recordings(clock).map((r, i) => ({
            ...r, gpsStart: ride.clips[i].t0 + 1.5,
            gps: Array.from({ length: Math.floor(r.duration) }, (_, t) => ({ t, lat: ride.at(ride.clips[i].t0 + t).lat, lng: ride.at(ride.clips[i].t0 + t).lng }))
        }))
        const res = autoSync(recs, track, () => 0)
        expect(res).toMatchObject({ method: 'gps', confidence: 1 })
        // no reference point needed, unless a recording is somewhere else or the match is poor
        const placed = placeRecordings(recs, res.sync)
        expect(isCertain(res, placed, track)).toBe(true)
        expect(isCertain(res, [...placed, { rec: recs[0], t0: track.t1 + 5, t1: track.t1 + 100 }], track)).toBe(false)
        expect(isCertain({ ...res, confidence: 0.4 }, placed, track)).toBe(false)
        expect(isCertain({ ...res, method: 'motion' }, placed, track)).toBe(false)
        expect([isCertain(undefined, placed, track), isCertain(res, placed, undefined), isCertain(res, [], track)]).toEqual([false, false, false])
        expect(Math.abs(placeRecordings(recs, res.sync)[0].t0 - ride.clips[0].t0)).toBeLessThan(0.7)
    })
})

describe('suggestions', () => {
    const coverage = ride.clips.map((c: any) => ({ t0: c.t0, t1: c.t1 }))
    const cuts = suggestCuts(track, coverage, settings.stops)

    test('cuts all traffic lights, nothing else', () => {
        const lights = LIGHTS.map((l: any) => {
            let t = track.t0
            while (ride.at(t).s < l.s - 0.5) t++
            return { t0: t, t1: t + l.wait }
        })
        expect(cuts).toHaveLength(lights.length)
        cuts.forEach((c, i) => {
            expect(c.t0).toBeLessThan(lights[i].t0 + 3)
            expect(c.t1).toBeGreaterThan(lights[i].t1 - 3)
            expect(c.t1 - c.t0).toBeLessThan(lights[i].t1 - lights[i].t0 + 35)
        })
    })

    const placements = recordings(0).map((rec, i) => ({ rec, t0: ride.clips[i].t0, t1: ride.clips[i].t1 }))
    const whole = { t0: track.t0, t1: track.t1 }

    test('starts a new candidate where the camera was switched off while riding', () => {
        const candidates = suggestCandidates(track, coverage, cuts, 'Test', () => 'DE')
        expect(candidates.map(c => [c.name, c.country])).toEqual([['Test 1', 'DE'], ['Test 2', 'DE']])
        expect(candidates.map(c => c.next)).toEqual([candidates[1].id, undefined])
    })

    describe('long ride', () => {
        // 2 h at 6 m/s, with stops of 30 s after 32 and 80 min
        const stops = [1920, 4800], T = 1_800_000_000
        const ridden = (s: number) => 6 * (s - stops.reduce((sum, t) => sum + Math.min(30, Math.max(0, s - t)), 0))
        const long = buildTrack(Array.from({ length: 7201 }, (_, s) => ({ t: T + s, lat: 50 + ridden(s) / 111195, lng: 8, ele: 200 })), settings.track)
        const range = (a: number, b: number) => ({ t0: T + a, t1: T + b })
        const minutes = (recs: { t0: number, t1: number }[], seconds?: number) => {
            const cuts = suggestCuts(long, recs, settings.stops)
            return suggestCandidates(long, recs, cuts, 'Test', () => '', seconds).map(c => [c.t0, c.t1].map(t => Math.round((t - T) / 60)))
        }

        test('one video per recording', () => {
            // the second begins directly after the first, the third a few metres further on, the last one is too short
            const recs = [range(0, 1500), range(1500, 3600), range(3610, 6000), range(6500, 6600)]
            expect(minutes(recs)).toEqual([[0, 25], [25, 60], [60, 100]])
            expect(minutes([...recs].reverse())).toEqual([[0, 25], [25, 60], [60, 100]])
            // placed on top of each other: nothing is in two videos
            expect(minutes([range(0, 1500), range(1200, 3600)])).toEqual([[0, 25], [25, 60]])
        })

        test('videos of about 30 minutes, split at a stop if there is one near', () => {
            const [a, b, c, d, ...none] = minutes([range(0, 7200)], 1800)
            expect(none).toEqual([])
            // 32 min: the first stop
            expect(a).toEqual([0, 32])
            for (const [from, to] of [a, b, c, d]) { expect(to - from).toBeGreaterThanOrEqual(24); expect(to - from).toBeLessThanOrEqual(36) }
            expect(b[1]).toBeLessThanOrEqual(c[0]); expect(c[1]).toBeLessThanOrEqual(d[0]); expect(d[1]).toBe(120)
            // recordings are joined, but not over a part that was ridden with the camera off
            expect(minutes([range(0, 900), range(905, 1900)], 1800)).toEqual([[0, 32]])
            expect(minutes([range(0, 900), range(1000, 1900)], 1800)).toEqual([[0, 15], [17, 32]])
        })
    })

    test('a video of the user replaces the untouched suggestion of the same part', () => {
        const [a, b] = suggestCandidates(track, coverage, cuts, 'Test')
        // from a recording: a little longer than the suggestion, which begins behind the first stop
        const { candidates, replaced } = replaceSuggestions([a, b], { t0: a.t0 - 5, t1: a.t1 + 5 })
        expect(replaced).toEqual([a])
        expect(candidates.map(c => c.enabled)).toEqual([false, true])
        expect(replaceSuggestions([a, b], { t0: a.t0 + 20, t1: a.t0 + 60 }).replaced).toEqual([a])
        // only the edge in common, or changed by the user
        expect(replaceSuggestions([a, b], { t0: a.t1 - 10, t1: b.t0 + 10 }).replaced).toEqual([])
        expect(replaceSuggestions([{ ...a, suggested: undefined }], a).replaced).toEqual([])
        expect(newCandidate(a, 'x', '').suggested).toBeUndefined()
    })

    test('counts what the cuts take out of the video only', () => {
        const cut = (t0: number, t1: number, enabled = true) => ({ id: `${t0}`, source: 'stop' as const, enabled, t0, t1 })
        const range = { t0: 1000, t1: 2000 }, filmed = [{ t0: 0, t1: 1500 }, { t0: 1600, t1: 3000 }]
        // over the edge
        expect(removedByCuts(range, filmed, [cut(400, 1010)])).toEqual({ count: 1, seconds: 10 })
        expect(removedByCuts(range, filmed, [cut(400, 1000.5)])).toEqual({ count: 0, seconds: 0 })
        // overlapping, and not removed
        expect(removedByCuts(range, filmed, [cut(1100, 1130), cut(1120, 1150), cut(1200, 1300, false)])).toEqual({ count: 2, seconds: 50 })
        // the camera was off
        expect(removedByCuts(range, filmed, [cut(1510, 1590)])).toEqual({ count: 0, seconds: 0 })
        expect(removedByCuts(range, filmed, [cut(1490, 1605)])).toEqual({ count: 1, seconds: 15 })
    })

    test('knows which joins change the position', () => {
        const joins = findJoins(keptIntervals(whole, coverage, cuts), track, placements, cuts, { [cuts[0].id]: false })
        expect(joins.map(j => j.kind)).toEqual(['cut', 'cut', 'off', 'cut'])
        expect(joins[0]).toMatchObject({ key: cuts[0].id, marker: false })
        const off = joins[2]
        expect(off).toMatchObject({ key: 'off:r1', marker: true })
        expect(Math.abs(off.distance - 450)).toBeLessThan(40)
    })

    test('a new search keeps the decisions of the user', () => {
        const old = [{ ...cuts[0], enabled: false }, { ...cuts[1], t0: cuts[1].t0 - 5, edited: true }, { id: 'm', source: 'manual' as const, enabled: true, t0: 1, t1: 2 }]
        const merged = mergeCuts(old, suggestCuts(track, coverage, settings.stops))
        expect(merged.map(c => [c.id === cuts[0].id, c.enabled])).toEqual([[false, true], [true, false], [false, true], [false, true]])
        expect(merged[2]).toEqual(old[1])
    })

    test('the route closes the gap at a cut, as Incyclist does', () => {
        const plan = planCandidate(whole, { cuts, markers: {} }, placements, track)
        const route = planRoute(plan, track)!
        const marked = plan.joins.filter(j => j.marker).length
        expect(marked).toBeGreaterThanOrEqual(1)
        expect(route.points.filter(p => p.cut)).toHaveLength(marked)
        route.points.slice(1).forEach((p, i) => {
            const q = route.points[i], kmh = (p.distance - q.distance) / (p.ms - q.ms) * 3600
            expect(p.ms).toBeGreaterThan(q.ms)
            expect(kmh).toBeGreaterThan(2)
            expect(kmh).toBeLessThan(65)
        })
        expect(route.points.at(-1)!.ms).toBe(Math.round(route.duration * 1000))
        const filmed = plan.kept.reduce((s, k) => s + sampleTrack(track, k.t1).dist - sampleTrack(track, k.t0).dist, 0)
        expect(Math.abs(route.distance / filmed - 1)).toBeLessThan(0.01)
    })

    test('finds what would look wrong, and the fixes work', () => {
        const kept = keptIntervals(whole, coverage, [])
        const slow = findProblems(track, kept, []).filter(p => p.kind === 'slow')
        expect(slow).toHaveLength(LIGHTS.length)
        const joins = findJoins(keptIntervals(whole, coverage, cuts), track, placements, cuts, {})
        const spike = track.t0 + 300
        // 15 m too high for a while, and a position that is 40 m ahead
        const wrong = [{ id: 'e', kind: 'ele-shift' as const, t0: spike, t1: spike + 24, delta: 12 }, { id: 'p', kind: 'move' as const, t: track.t0 + 430, radius: 5, east: 40, north: 0 }]
        const bad = buildTrack(points, settings.track, wrong)
        const found = findProblems(bad, keptIntervals(whole, coverage, cuts), joins)
        const near = (kind: string, t: number) => found.find(p => p.kind === kind && p.t0 <= t && p.t1 >= t)
        expect(near('gradient', spike + 12)).toBeDefined()
        expect(near('speed', track.t0 + 430)).toBeDefined()

        // the task list: accept every recommendation, as often as there is something open
        const kept2 = keptIntervals(whole, coverage, cuts)
        let project = { ...settings, corrections: wrong as Correction[], cuts }
        const list = () => listIssues(findProblems(buildTrack(points, settings.track, project.corrections), kept2, joins), project, whole)
        const first = list()
        expect(first.length).toBeGreaterThanOrEqual(2)
        expect(first.every(i => i.state === 'open')).toBe(true)
        const accept = () => { project = list().filter(i => i.state === 'open').reduce((p, i) => ({ ...p, ...solve(p, i, i.recommended) }), project) }
        accept()
        const once = list()
        console.info(once.map(i => `${i.kind} ${i.value.toFixed(0)} ${i.state} ${i.tried.join('+')}`).join(', '))
        expect(once.filter(i => i.state === 'solved').length).toBeGreaterThan(first.length / 2)
        for (let i = 0; i < 4; i++) accept()
        expect(list().filter(i => i.state === 'open')).toEqual([])
    })

    test('issues are dismissed, solved in another way and opened again', () => {
        const problem = { id: 'gradient-100', kind: 'gradient' as const, t0: 100, t1: 130, value: 19, limit: 9 }
        const other = { id: 'jump-500', kind: 'jump' as const, t0: 500, t1: 520, value: 80, marker: 'off:r1' }
        const range = { t0: 0, t1: 1000 }
        let project = defaultProject(), found: Parameters<typeof listIssues>[0] = [problem, other]
        const list = () => listIssues(found, project, range), states = () => list().map(i => i.state)
        const [gradient, jump] = list()
        expect([gradient.recommended, jump.recommended]).toEqual(['smooth', 'marker'])
        project = { ...project, ...solve(project, gradient, 'keep') }
        expect(states()).toEqual(['kept', 'open'])
        // a dismissed one stays dismissed if its edges are found a little differently, and counts only where it is
        found = [{ ...problem, id: 'gradient-103', t0: 103 }, other]
        expect(states()).toEqual(['kept', 'open'])
        expect(listIssues([], project, { t0: 200, t1: 300 })).toEqual([])
        // instead of that: limited, to what is plausible there
        project = { ...project, ...solve(project, list()[0], 'limit') }
        expect(project.corrections).toMatchObject([{ kind: 'ele-limit' }])
        expect(project.decisions).toHaveLength(1)
        // still there: open again, with the next solution
        expect(list()[0]).toMatchObject({ state: 'open', tried: ['limit'], recommended: 'smooth' })
        project = { ...project, ...solve(project, list()[0], 'smooth') }
        found = [other]
        expect(list()[0]).toMatchObject({ state: 'solved', tried: ['limit', 'smooth'] })
        expect(project.corrections).toHaveLength(2)
        // removed by hand, e.g. in the list of corrections
        expect(listIssues(found, { ...project, corrections: [] }, range).map(i => i.kind)).toEqual(['jump'])
        project = { ...project, ...reopen(project, list()[0]) }
        expect([project.corrections, project.decisions]).toEqual([[], []])
        project = { ...project, ...solve(project, list()[0], 'marker') }
        expect(project.markers).toEqual({ 'off:r1': true })
        expect(readProject(JSON.stringify(project))!.decisions).toEqual(project.decisions)
        project = { ...project, ...reopen(project, listIssues([], project, range)[0]) }
        expect(project.markers).toEqual({})
    })
})

describe('files', () => {
    test('GoPro names', () => {
        expect(parseGoProName('/a/GH020123.MP4')).toEqual({ video: 'H0123', chapter: 2 })
        expect(parseGoProName('GOPR0123.MP4')).toEqual({ video: '0123', chapter: 0 })
        expect(parseGoProName('C:\\x\\GP010123.MP4')).toEqual({ video: '0123', chapter: 1 })
        expect(parseGoProName('ride.mp4')).toBeUndefined()
        expect(lrvNames('/a/GX010123.MP4')).toContain('/a/GL010123.LRV')
    })
    test('chapters become one recording', () => {
        const file = (path: string, created: number) => ({ path, created, duration: 10, fps: 30, width: 1, height: 1, codec: 'avc1' })
        const recs = groupChapters([file('/a/GH020001.MP4', 5), file('/a/GH010002.MP4', 90), file('/a/GH010001.MP4', 5)])
        expect(recs.map(r => [r.name, r.duration, r.chapters.length])).toEqual([['GH010001.MP4', 20, 2], ['GH010002.MP4', 10, 1]])
    })
    test('GPX', () => {
        const route = { points: points.slice(0, 5).map((p, i) => ({ ...p, ele: p.ele ?? 0, ms: i * 1000, distance: i * 5, cut: i === 3 })), distance: 20, ascent: 0, duration: 5, frames: 150 }
        const gpx = parseGpx(toRouteGpx('A & B', route))
        expect(gpx.name).toBe('A & B')
        expect(gpx.points).toHaveLength(5)
        expect(() => parseGpx('<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1" lon="3"/></trkseg></trk></gpx>')).toThrow('timestamps')
        expect(() => parseGpx('<kml/>')).toThrow('Not a GPX')
    })
    test('names', () => {
        expect(fileBase('Köln – Straße #1')).toBe('Koeln_Strasse_1')
        const named = (name: string, country = 'DE') => ({ name, country })
        expect(fileBases([named('a'), named('A'), named('b', '')])).toEqual(['DE_a', 'DE_A_2', 'b'])
    })
    test('the time of a cut is read back without rounding error', () => {
        // the same calculation as in Incyclist
        const parse = (s: string) => { const p = s.split(':'); return Number(p[2]) + Number(p[1]) * 60 + Number(p[0]) * 3600 }
        expect(cutTime(10_000)).toBe('0:00:10')
        expect(cutTime(3_723_000)).toBe('1:02:03')
        for (let ms = 1; ms < 9_000_000; ms += 1237) expect(parse(cutTime(ms))).toBe(ms / 1000)
    })
    test('projects of version 0.1 are still read', () => {
        const segment = (id: string) => ({ id, name: id, t0: 1, t1: 2, previewT: 1, enabled: true })
        const old = { version: 1, videoFiles: ['a.mp4'], sync: { clockOffset: 5, nudge: 1, adjust: {} }, track: settings.track, stops: settings.stops, corrections: [], cuts: [],
            segments: [segment('x'), segment('y')], exportSettings: { height: 720, quality: 'high', encoder: 'software', cropTo16x9: true, chain: true, loop: true, country: 'AT', description: 'd', writeGpx: true } }
        const project = readProject(JSON.stringify(old))!
        expect(project.version).toBe(2)
        expect(project.sync).toEqual({ clockOffset: 5, nudge: 1, adjust: {}, references: [] })
        expect(project.candidates.map(c => [c.id, c.country, c.description, c.next])).toEqual([['x', 'AT', 'd', 'y'], ['y', 'AT', 'd', 'x']])
        expect(project.exportSettings).toEqual({ ...STANDARD, height: 720, crf: 18 })
        expect(project.decisions).toEqual([])
        expect(project).not.toHaveProperty('segments')
        expect(readProject(JSON.stringify(project))).toEqual(project)
        expect(readProject('{"a":1}')).toBeUndefined()
    })
    test('intervals and frame rates', () => {
        expect(subtract([{ t0: 0, t1: 10 }], [{ t0: 2, t1: 3 }, { t0: 9, t1: 12 }])).toEqual([{ t0: 0, t1: 2 }, { t0: 3, t1: 9 }])
        expect(outputFps(59.94)).toEqual({ num: 30000, den: 1001 })
        expect(outputFps(50)).toEqual({ num: 25, den: 1 })
        expect(outputFps(120)).toEqual({ num: 30, den: 1 })
        expect(outputFps(59.94, 60)).toEqual({ num: 60000, den: 1001 })
        expect(outputFps(59.94, 25)).toEqual({ num: 25, den: 1 })
        expect(outputFps(50, 50)).toEqual({ num: 50, den: 1 })
        expect(outputFps(25, 60)).toEqual({ num: 25, den: 1 })
    })
    test('size of the video and time left', () => {
        const source = { width: 3840, height: 2160, fps: 30, seconds: 70 * 60 }
        const { low, high } = estimateSize(STANDARD, source)
        expect([low, high].map(b => Math.round(b / 1e9))).toEqual([11, 29])
        expect(estimateSize(STANDARD, { ...source, width: 1920, height: 1080 })).toEqual({ low, high })
        for (const s of [BUILT_IN.small, BUILT_IN.h265]) expect(estimateSize(s, source).high).toBeLessThan(high)
        for (const s of [BUILT_IN.high, BUILT_IN.uhd]) expect(estimateSize(s, source).low).toBeGreaterThan(low)
        const bitrate = estimateSize({ ...STANDARD, mode: 'bitrate', bitrate: 8 }, { ...source, seconds: 1000 })
        expect((bitrate.low + bitrate.high) / 2).toBeCloseTo(1e9, -3)
        const list = [{ low: 1, high: 2 }, { low: 3, high: 5 }]
        expect(sumSizes(list)).toEqual({ low: 4, high: 7 })
        expect([neededSpace(list), neededSpace([])]).toEqual([12, 0])
        expect(remainingSeconds(60, 0.25)).toBe(180)
        expect([remainingSeconds(5, 0.5), remainingSeconds(60, 0.001)]).toEqual([undefined, undefined])
        expect([projectedSize(100, 0.5), projectedSize(100, 0.01)]).toEqual([200, undefined])
    })
    test('export presets', () => {
        for (const settings of Object.values(BUILT_IN)) expect(readSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings)
        expect(readSettings({ codec: 'x', height: 5, crf: 99, bitrate: 'a', encoder: 'hardware' })).toEqual({ ...STANDARD, encoder: 'hardware' })
        expect(sameSettings(STANDARD, { ...STANDARD, bitrate: 50 })).toBe(true)
        expect(sameSettings(STANDARD, { ...STANDARD, mode: 'bitrate' })).toBe(false)
        const file = { presets: [{ id: 'a', name: 'Tacx', settings: { ...STANDARD, mode: 'bitrate' as const, bitrate: 20 } }], defaultId: 'a' }
        expect(readPresets(JSON.stringify(file))).toEqual(file)
        expect(readPresets('broken')).toEqual({ presets: [] })
        expect(readPresets(undefined)).toEqual({ presets: [], defaultId: undefined })
    })
})
