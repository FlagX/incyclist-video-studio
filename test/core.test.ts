import { describe, expect, test } from 'vitest'
import { groupChapters, lrvNames, parseGoProName } from '../src/core/chapters'
import { distanceBetween } from '../src/core/geo'
import { parseGpx, toGpx } from '../src/core/gpx'
import { subtract } from '../src/core/intervals'
import { buildRoute, fileBase, fileBases, nextSegmentId, outputFps, planPieces } from '../src/core/route'
import { findJumps, keptIntervals, suggestCuts, suggestSegments } from '../src/core/suggest'
import { autoSync, placeRecordings } from '../src/core/sync'
import { buildTrack, nearestTime, sampleTrack } from '../src/core/track'
import { defaultProject, type Recording, type Segment } from '../src/core/types'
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

    test('starts a new segment where the camera was switched off while riding', () => {
        const segments = suggestSegments(track, coverage, cuts, 'Test')
        expect(segments.map(s => s.name)).toEqual(['Test 1', 'Test 2'])
        const whole = keptIntervals({ t0: track.t0, t1: track.t1 }, coverage, cuts)
        const jumps = findJumps(whole, track)
        expect(jumps).toHaveLength(1)
        expect(Math.abs(jumps[0].distance - 450)).toBeLessThan(40)
    })

    test('route is continuous across cuts and jumps', () => {
        const placements = recordings(0).map((rec, i) => ({ rec, t0: ride.clips[i].t0, t1: ride.clips[i].t1 }))
        const kept = keptIntervals({ t0: track.t0, t1: track.t1 }, coverage, cuts)
        const fps = outputFps(59.94)
        const pieces = planPieces(kept, placements, fps)
        expect(pieces).toHaveLength(kept.length)
        const route = buildRoute(pieces, track, fps)

        route.points.slice(1).forEach((p, i) => {
            const q = route.points[i]
            expect(p.distance).toBeGreaterThan(q.distance)
            expect(Math.abs(p.ele - q.ele) / (p.distance - q.distance)).toBeLessThan(0.25)
        })
        route.mappings.slice(1).forEach((m, i) => {
            const q = route.mappings[i]
            const kmh = (m.distance - q.distance) / (m.frame - q.frame) * 29.97 * 3.6
            expect(kmh).toBeGreaterThan(4)
            expect(kmh).toBeLessThan(60)
        })
        expect(route.mappings.at(-1)!.distance).toBe(route.distance)
        expect(route.points.at(-1)!.distance).toBe(route.distance)
        expect(route.mappings.at(-1)!.frame).toBeLessThanOrEqual(pieces.reduce((s, p) => s + p.frames, 0))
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
        expect(parseGpx(toGpx('A & B', points.slice(0, 5))).name).toBe('A & B')
        expect(() => parseGpx('<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1" lon="3"/></trkseg></trk></gpx>')).toThrow('timestamps')
        expect(() => parseGpx('<kml/>')).toThrow('Not a GPX')
    })
    test('names', () => {
        expect(fileBase('Köln – Straße #1')).toBe('Koeln_Strasse_1')
        const segment = (name: string) => ({ id: name, name }) as Segment
        expect(fileBases([segment('a'), segment('A'), segment('b')], 'DE')).toEqual(['DE_a', 'DE_A_2', 'DE_b'])
        const list = [segment('a'), segment('b')]
        expect(nextSegmentId(list, 0, { chain: true, loop: false })).toBe('b')
        expect(nextSegmentId(list, 1, { chain: true, loop: false })).toBeUndefined()
        expect(nextSegmentId(list, 1, { chain: true, loop: true })).toBe('a')
    })
    test('intervals and frame rates', () => {
        expect(subtract([{ t0: 0, t1: 10 }], [{ t0: 2, t1: 3 }, { t0: 9, t1: 12 }])).toEqual([{ t0: 0, t1: 2 }, { t0: 3, t1: 9 }])
        expect(outputFps(59.94)).toEqual({ num: 30000, den: 1001 })
        expect(outputFps(50)).toEqual({ num: 25, den: 1 })
        expect(outputFps(120)).toEqual({ num: 30, den: 1 })
    })
})
