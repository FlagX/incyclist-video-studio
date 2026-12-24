import { LocalPlane } from './geo'
import type { Interval, Recording, ReferencePoint, SyncState } from './types'
import { type RideTrack, sampleTrack } from './track'

export interface Placement extends Interval { rec: Recording }

export type SyncMethod = 'gps' | 'motion' | 'clock' | 'none'
export interface SyncResult { sync: SyncState, method: SyncMethod, /** 0..1 */ confidence: number }

/** below this the user is asked for a reference point */
export const GOOD_MATCH = 0.5

/** recordings that are completely before or after the ride */
export const outsideRide = (placements: Placement[], ride: Interval) => placements.filter(p => p.t1 < ride.t0 || p.t0 > ride.t1)

/** The GPS of the camera fits to the ride: no reference point is needed */
export const isCertain = (result: { method: string, confidence: number } | undefined, placements: Placement[], ride: Interval | undefined): boolean =>
    !!ride && placements.length > 0 && result?.method === 'gps' && result.confidence >= GOOD_MATCH && !outsideRide(placements, ride).length

const QUARTER = 900

const automaticStart = (rec: Recording, sync: SyncState) => rec.gpsStart ?? rec.created + sync.clockOffset

/** Without a reference point of its own a recording follows the closest one that has one: the clock error is the same */
export const recordingStart = (rec: Recording, sync: SyncState, recs: Recording[]): number => {
    const known = sync.references.flatMap(ref => {
        const r = recs.find(r => r.id === ref.recId)
        return r ? [{ r, shift: ref.t - ref.at - automaticStart(r, sync) }] : []
    }).sort((a, b) => Math.abs(a.r.created - rec.created) - Math.abs(b.r.created - rec.created))
    const own = known.find(k => k.r.id === rec.id) ?? known[0]
    return automaticStart(rec, sync) + (own?.shift ?? 0) + sync.nudge + (sync.adjust[rec.id] ?? 0)
}

/** The picture at `at` seconds of a recording belongs to the ride time `t` */
export const withReference = (sync: SyncState, ref: ReferencePoint): SyncState => ({
    ...sync, nudge: 0, adjust: { ...sync.adjust, [ref.recId]: 0 }, references: [...sync.references.filter(r => r.recId !== ref.recId), ref]
})

export const placeRecordings = (recs: Recording[], sync: SyncState): Placement[] =>
    recs.map(rec => {
        const t0 = recordingStart(rec, sync, recs)
        return { rec, t0, t1: t0 + rec.duration }
    }).sort((a, b) => a.t0 - b.t0)

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** The camera stores local time without time zone. Finds the offset that places the recordings onto the ride. */
const guessClock = (recs: Recording[], track: RideTrack, timeZone: (created: number) => number) => {
    const total = recs.reduce((s, r) => s + r.duration, 0)
    const expected = -timeZone(recs[0].created)
    let best = { offset: expected, score: -Infinity, overlap: 0 }
    for (let k = -14 * 4; k <= 14 * 4; k++) {
        const offset = k * QUARTER
        const overlap = recs.reduce((s, r) =>
            s + Math.max(0, Math.min(track.t1, r.created + offset + r.duration) - Math.max(track.t0, r.created + offset)), 0) / total
        const score = overlap - Math.abs(offset - expected) / 3600 * 0.05
        if (score > best.score) best = { offset, score, overlap }
    }
    return best
}

/** 0 = standing, 1 = riding; relative to the range within the recording */
const motionFeature = (values: number[]): number[] => {
    const sorted = [...values].sort((a, b) => a - b)
    const low = sorted[Math.floor(sorted.length * 0.02)], high = sorted[Math.floor(sorted.length * 0.6)]
    if (!(high > low)) return []
    const v = values.map(m => clamp01((m - low) / (high - low)))
    return v.map((_, i) => ((v[i - 1] ?? v[i]) + v[i] + (v[i + 1] ?? v[i])) / 3)
}

/** Shifts the recordings along the ride and compares "camera is moving" with the speed */
export const correlateMotion = (recs: Recording[], track: RideTrack, offset: number, range: number) => {
    const signals = recs.filter(r => r.motion && r.duration > 20)
        .map(r => ({ start: r.created, values: motionFeature(r.motion!.values) })).filter(s => s.values.length > 0)
    if (!signals.length) return undefined

    const speed = Float64Array.from(track.speed, s => clamp01(s / 2))
    const total = signals.reduce((s, r) => s + r.values.length, 0)

    const scoreAt = (shift: number) => {
        let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0
        for (const { start, values } of signals) {
            const pos = start + offset + shift - track.t0 + 0.5
            const base = Math.floor(pos), u = pos - base
            for (let i = Math.max(0, -base); i < values.length && base + i + 1 < speed.length; i++) {
                const a = values[i], b = speed[base + i] * (1 - u) + speed[base + i + 1] * u
                n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b
            }
        }
        if (n < total * 0.7) return -1
        const va = saa - sa * sa / n, vb = sbb - sb * sb / n
        return va > 1e-6 && vb > 1e-6 ? (sab - sa * sb / n) / Math.sqrt(va * vb) : 0
    }

    let best = { shift: 0, score: -1 }
    const scores: { shift: number, score: number }[] = []
    const step = range > 3600 ? 2 : 1
    for (let shift = -range; shift <= range; shift += step) {
        const score = scoreAt(shift)
        scores.push({ shift, score })
        if (score > best.score) best = { shift, score }
    }
    const coarse = best.shift
    for (let shift = coarse - step; shift <= coarse + step; shift += 0.1) {
        const score = scoreAt(shift)
        if (score > best.score) best = { shift, score }
    }
    const second = Math.max(0, ...scores.filter(s => Math.abs(s.shift - coarse) > 20).map(s => s.score))
    return { shift: best.shift, score: best.score, confidence: clamp01((best.score - 0.3) / 0.4) * clamp01((best.score - second) / 0.15) }
}

/** Compares the positions of both GPS devices to remove the remaining delay between their clocks */
const refineByPosition = (recs: Recording[], track: RideTrack, sync: SyncState) => {
    const plane = new LocalPlane(track.lat[0], track.lng[0])
    const samples = recs.flatMap(rec => {
        if (rec.gpsStart === undefined || !rec.gps) return []
        const step = Math.max(1, Math.floor(rec.gps.length / 600)), start = recordingStart(rec, sync, recs)
        return rec.gps.filter((_, i) => i % step === 0).map(p => ({ t: start + p.t, x: plane.x(p.lng), y: plane.y(p.lat) }))
    }).filter(p => p.t > track.t0 + 10 && p.t < track.t1 - 10)
    if (samples.length < 20) return { shift: 0, error: Number.NaN }

    let best = { shift: 0, error: Infinity }
    for (let shift = -8; shift <= 8; shift += 0.1) {
        const error = median(samples.map(s => {
            const p = sampleTrack(track, s.t + shift)
            return Math.hypot(plane.x(p.lng) - s.x, plane.y(p.lat) - s.y)
        }))
        if (error < best.error) best = { shift, error }
    }
    return best
}

export const autoSync = (recs: Recording[], track: RideTrack, timeZone: (created: number) => number): SyncResult => {
    const sync: SyncState = { clockOffset: 0, nudge: 0, adjust: {}, references: [] }
    if (!recs.length) return { sync, method: 'none', confidence: 0 }

    const onRide = recs.filter(r => r.gpsStart !== undefined && r.gpsStart < track.t1 && r.gpsStart + r.duration > track.t0)
    if (onRide.length) {
        // recordings without GPS reception use the clock error found with the other ones
        sync.clockOffset = median(onRide.map(r => r.gpsStart! - r.created))
        const { shift, error } = refineByPosition(onRide, track, sync)
        if (Number.isFinite(error) && error < 25) sync.nudge = Math.round(shift * 10) / 10
        return { sync, method: 'gps', confidence: !Number.isFinite(error) ? 0.7 : error < 25 ? 1 : 0.4 }
    }

    const clock = guessClock(recs, track, timeZone)
    const known = clock.overlap > 0.5
    if (!known) clock.offset = track.t0 - recs[0].created
    // the clock can be wrong by an hour (summer time) and still place the video somewhere on a long ride: search everywhere,
    // but believe the clock if both fit about equally well
    const near = known ? correlateMotion(recs, track, clock.offset, 600) : undefined
    const far = near && near.confidence > 0.8 ? near : correlateMotion(recs, track, clock.offset, Math.ceil(track.t1 - track.t0))
    const motion = near && far && near.score > far.score - 0.1 ? near : far
    if (motion && motion.confidence > 0.25) {
        sync.clockOffset = Math.round((clock.offset + motion.shift) * 10) / 10
        return { sync, method: 'motion', confidence: motion.confidence }
    }
    sync.clockOffset = clock.offset
    return { sync, method: known ? 'clock' : 'none', confidence: known ? 0.3 : 0 }
}
