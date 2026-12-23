import { LocalPlane } from './geo'
import type { Correction, Interval, NewCorrection, TrackPoint, TrackSettings } from './types'

/** longest time without GPS point that is bridged by the filter, longer gaps become a straight line */
const MAX_BRIDGE = 30
/** white noise acceleration of a cyclist, (m/s²)²·s */
const ACCELERATION = 0.8
/** innovations beyond this many standard deviations are GPS errors ... */
const OUTLIER_SIGMA = 8
/** ... unless they persist for this many points */
const MAX_OUTLIERS = 2
/** the bike stands if it gets less than this many metres away within the window (seconds): the position only drifts */
const STANDSTILL = 9
const STANDSTILL_WINDOW = 20
/** resolution of the elevation profile, metres */
export const BIN = 5

export interface TerrainSample { t: number, ele: number }

/** Cleaned recording, sampled once per second */
export interface RideTrack {
    t0: number
    t1: number
    lat: Float64Array
    lng: Float64Array
    ele: Float64Array
    /** metres since t0, never decreasing */
    dist: Float64Array
    /** m/s */
    speed: Float64Array
    /** elevation every `BIN` metres of `dist` */
    profile: Float64Array
    /** times without GPS data */
    gaps: Interval[]
    stats: { rawDistance: number, distance: number, rawAscent: number, ascent: number, outliers: number, hasElevation: boolean }
}

/**
 * Finds positions that do not fit to the points around them. Every pair of neighbours predicts the position in between:
 * in a sharp turn at least the closest pairs are right, next to a single wrong point at least one of three pairs is.
 */
const findOutliers = (ts: number[], xs: number[], ys: number[]): Set<number> => {
    const res = new Set<number>()
    const middle = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]
    for (let i = 1; i < ts.length - 1; i++) {
        const errors: number[] = [], steps: number[] = []
        for (let k = 1; k <= 3 && i - k >= 0 && i + k < ts.length; k++) {
            const a = i - k, b = i + k
            if (ts[b] - ts[a] > MAX_BRIDGE) break
            const u = (ts[i] - ts[a]) / (ts[b] - ts[a])
            errors.push(Math.hypot(xs[i] - xs[a] - (xs[b] - xs[a]) * u, ys[i] - ys[a] - (ys[b] - ys[a]) * u))
            steps.push(Math.hypot(xs[b] - xs[a], ys[b] - ys[a]) / (2 * k))
        }
        if (errors.length && middle(errors) > 15 + middle(steps) * 0.7) res.add(i)
    }
    return res
}

/** Constant velocity Kalman filter with backward (RTS) smoothing for x and y, which share the covariance. */
const smoothRun = (ts: number[], xs: number[], ys: number[], sigma: number) => {
    const n = ts.length
    const r = sigma * sigma
    // state x, vx, y, vy and covariance p00, p01, p11, filtered (f) and predicted (p)
    const f = Array.from({ length: n }, () => new Float64Array(7))
    const p = Array.from({ length: n }, () => new Float64Array(7))
    let outliers = 0, inRow = 0

    f[0].set([xs[0], 0, ys[0], 0, r, 0, 100])
    p[0].set(f[0])
    for (let i = 1; i < n; i++) {
        const dt = ts[i] - ts[i - 1]
        const [x, vx, y, vy, a, b, c] = f[i - 1]
        const px = x + vx * dt, py = y + vy * dt
        let p00 = a + 2 * dt * b + dt * dt * c + ACCELERATION * dt ** 3 / 3
        let p01 = b + dt * c + ACCELERATION * dt * dt / 2
        let p11 = c + ACCELERATION * dt
        const ix = xs[i] - px, iy = ys[i] - py

        if (ix * ix + iy * iy > OUTLIER_SIGMA ** 2 * (p00 + r)) {
            inRow++
            if (inRow <= MAX_OUTLIERS) {
                outliers++
                p[i].set([px, vx, py, vy, p00, p01, p11])
                f[i].set(p[i])
                continue
            }
            // the "error" persists: the filter was wrong, start over from here
            p00 += ix * ix + iy * iy; p11 += 100
        }
        inRow = 0
        p[i].set([px, vx, py, vy, p00, p01, p11])
        const s = p00 + r, k0 = p00 / s, k1 = p01 / s
        f[i].set([px + k0 * ix, vx + k1 * ix, py + k0 * iy, vy + k1 * iy, (1 - k0) * p00, (1 - k0) * p01, p11 - k1 * p01])
    }

    const s = f.map(v => v.slice())
    for (let i = n - 2; i >= 0; i--) {
        const dt = ts[i + 1] - ts[i]
        const [, , , , a, b, c] = f[i]
        const [px, pvx, py, pvy, q00, q01, q11] = p[i + 1]
        // gain = P F' (P_pred)^-1
        const det = q00 * q11 - q01 * q01
        const m00 = a + dt * b, m01 = b, m10 = b + dt * c, m11 = c
        const g00 = (m00 * q11 - m01 * q01) / det, g01 = (m01 * q00 - m00 * q01) / det
        const g10 = (m10 * q11 - m11 * q01) / det, g11 = (m11 * q00 - m10 * q01) / det
        const dx = s[i + 1][0] - px, dvx = s[i + 1][1] - pvx, dy = s[i + 1][2] - py, dvy = s[i + 1][3] - pvy
        s[i][0] = f[i][0] + g00 * dx + g01 * dvx
        s[i][1] = f[i][1] + g10 * dx + g11 * dvx
        s[i][2] = f[i][2] + g00 * dy + g01 * dvy
        s[i][3] = f[i][3] + g10 * dy + g11 * dvy
    }
    return { states: s, outliers }
}

/** cubic interpolation from positions and velocities */
const hermite = (p0: number, v0: number, p1: number, v1: number, dt: number, u: number) => {
    const u2 = u * u, u3 = u2 * u
    return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * dt * v0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * dt * v1
}

/** Locally linear, gaussian weighted regression over equidistant bins: keeps gradients, also at both ends */
const smoothBins = (values: Float64Array, weights: Float64Array, sigma: number): Float64Array => {
    const n = values.length, half = Math.ceil(3 * sigma / BIN)
    const kernel = Array.from({ length: half + 1 }, (_, k) => Math.exp(-0.5 * (k * BIN / sigma) ** 2))
    return values.map((value, i) => {
        let s0 = 0, s1 = 0, s2 = 0, v0 = 0, v1 = 0
        for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++) {
            const d = k - i, w = weights[k] * kernel[Math.abs(d)]
            s0 += w; s1 += w * d; s2 += w * d * d; v0 += w * values[k]; v1 += w * d * values[k]
        }
        const det = s0 * s2 - s1 * s1
        return det > 1e-9 * s0 * s2 ? (s2 * v0 - s1 * v1) / det : value
    })
}

/** removes single elevation values which are far away from their neighbours */
const removeEleSpikes = (points: TrackPoint[]): TerrainSample[] => {
    const list = points.filter(p => p.ele !== undefined) as (TrackPoint & { ele: number })[]
    return list.filter((p, i) => {
        const near = list.slice(Math.max(0, i - 7), i + 8).map(q => q.ele).sort((a, b) => a - b)
        const median = near[near.length >> 1]
        const spread = near.map(e => Math.abs(e - median)).sort((a, b) => a - b)[near.length >> 1]
        return Math.abs(p.ele - median) <= Math.max(5, 4 * spread)
    })
}

const ascentOf = (values: ArrayLike<number>) => {
    let sum = 0
    for (let i = 1; i < values.length; i++) sum += Math.max(0, values[i] - values[i - 1])
    return sum
}

const lookup = (values: Float64Array, pos: number) => {
    const i = Math.min(values.length - 2, Math.max(0, Math.floor(pos)))
    const u = Math.min(1, Math.max(0, pos - i))
    return values.length < 2 ? values[0] : values[i] + (values[i + 1] - values[i]) * u
}

const accumulate = (x: Float64Array, y: Float64Array) => {
    const dist = new Float64Array(x.length), speed = new Float64Array(x.length)
    const moved = (a: number, b: number) => Math.hypot(x[b] - x[a], y[b] - y[a])
    const standing = new Uint8Array(x.length)
    for (let i = 0; i + STANDSTILL_WINDOW < x.length; i++) {
        const mid = i + STANDSTILL_WINDOW / 2, end = i + STANDSTILL_WINDOW
        if (moved(i, end) < STANDSTILL && moved(i, mid) < STANDSTILL && moved(mid, end) < STANDSTILL) standing.fill(1, i + 1, end + 1)
    }
    for (let i = 1; i < x.length; i++) dist[i] = dist[i - 1] + (standing[i] ? 0 : moved(i - 1, i))
    for (let i = 0; i < x.length; i++) {
        const a = Math.max(0, i - 1), b = Math.min(x.length - 1, i + 1)
        speed[i] = b > a ? (dist[b] - dist[a]) / (b - a) : 0
    }
    return { dist, speed }
}

const correctPositions = (x: Float64Array, y: Float64Array, t0: number, corrections: Correction[]) => {
    const n = x.length
    const index = (t: number) => Math.min(n - 1, Math.max(0, Math.round(t - t0)))
    for (const c of corrections) {
        if (c.kind === 'straight') {
            const a = index(c.t0), b = index(c.t1)
            if (b - a < 2) continue
            const { dist } = accumulate(x.slice(a, b + 1), y.slice(a, b + 1))
            const total = dist[b - a]
            const [xa, ya, xb, yb] = [x[a], y[a], x[b], y[b]]
            for (let i = a + 1; i < b; i++) {
                const u = total > 0 ? dist[i - a] / total : (i - a) / (b - a)
                x[i] = xa + (xb - xa) * u
                y[i] = ya + (yb - ya) * u
            }
        }
        else if (c.kind === 'speed-linear') {
            const a = index(c.t0), b = index(c.t1)
            if (b - a < 2) continue
            const px = x.slice(a, b + 1), py = y.slice(a, b + 1), n = b - a
            const { dist } = accumulate(px, py)
            const near = accumulate(x.slice(Math.max(0, a - 3), b + 4), y.slice(Math.max(0, a - 3), b + 4)).speed
            const v0 = Math.max(0.5, near[Math.min(3, a)]), v1 = Math.max(0.5, near[Math.min(3, a) + n])
            let k = 0
            for (let i = 1; i < n; i++) {
                const u = i / n
                // the range keeps its length, so the speeds at both ends are scaled to fit
                const s = dist[n] * (v0 * u + (v1 - v0) * u * u / 2) / ((v0 + v1) / 2)
                while (k < n - 1 && dist[k + 1] <= s) k++
                const w = dist[k + 1] > dist[k] ? (s - dist[k]) / (dist[k + 1] - dist[k]) : 0
                x[a + i] = px[k] + (px[k + 1] - px[k]) * w
                y[a + i] = py[k] + (py[k + 1] - py[k]) * w
            }
        }
        else if (c.kind === 'move') {
            for (let i = index(c.t - c.radius); i <= index(c.t + c.radius); i++) {
                const w = 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, Math.abs(t0 + i - c.t) / c.radius))
                x[i] += c.east * w
                y[i] += c.north * w
            }
        }
    }
}

const buildProfile = (samples: TerrainSample[], dist: Float64Array, t0: number, bins: number, sigma: number) => {
    const sum = new Float64Array(bins), count = new Float64Array(bins)
    for (const s of samples) {
        const pos = s.t - t0
        if (pos < 0 || pos > dist.length - 1) continue
        const bin = Math.min(bins - 1, Math.round(lookup(dist, pos) / BIN))
        sum[bin] += s.ele
        count[bin]++
    }
    // parts without measurement: straight line, with less influence on the smoothing
    const weights = new Float64Array(bins).fill(1)
    let last = -1
    for (let i = 0; i < bins; i++) {
        if (!count[i]) { weights[i] = 0.2; continue }
        sum[i] /= count[i]
        for (let k = last + 1; k < i; k++) sum[k] = last < 0 ? sum[i] : sum[last] + (sum[i] - sum[last]) * (k - last) / (i - last)
        last = i
    }
    if (last >= 0) sum.fill(sum[last], last + 1)
    return smoothBins(sum, weights, sigma)
}

/**
 * Marked starts and ends of climbs shift the profile along the road. The result tells for a distance where its elevation comes from.
 * The shift fades out on both sides, but never reaches the next mark: a climb lies exactly between its two marks.
 */
const climbShift = (corrections: Correction[], dist: Float64Array, t0: number) => {
    const total = dist[dist.length - 1]
    const marks = corrections.flatMap(c => {
        if (c.kind !== 'climb-start' && c.kind !== 'climb-end') return []
        const to = lookup(dist, c.t - t0), from = lookup(dist, c.from - t0)
        return [{ to, from, fade: Math.max(100, 3 * Math.abs(to - from)) }]
    }).sort((a, b) => a.to - b.to)
    const nodes = [{ to: 0, from: 0 }]
    const add = (to: number, from: number) => { if (to > nodes.at(-1)!.to && from > nodes.at(-1)!.from) nodes.push({ to, from }) }
    marks.forEach((m, i) => {
        const previous = marks[i - 1], start = m.to - m.fade
        if (start > (previous ? previous.to + previous.fade : 0)) {
            if (previous) add(previous.to + previous.fade, previous.to + previous.fade)
            add(start, start)
        }
        add(m.to, m.from)
    })
    const last = marks.at(-1)
    if (last) add(last.to + last.fade, last.to + last.fade)
    add(Math.max(total, nodes.at(-1)!.to + 1), Math.max(total, nodes.at(-1)!.from + 1))
    return (d: number) => {
        const i = Math.max(1, nodes.findIndex(n => n.to >= d)), a = nodes[i - 1], b = nodes[i] ?? a
        return b.to > a.to ? a.from + (b.from - a.from) * Math.min(1, (d - a.to) / (b.to - a.to)) : d
    }
}

/** keeps the gradient between -limit and limit (metres per bin) and the height at both ends */
const limitGradient = (part: Float64Array, limit: number) => {
    const n = part.length - 1, total = part[n] - part[0]
    const steps = Array.from({ length: n }, (_, i) => part[i + 1] - part[i])
    for (let round = 0; round < 50; round++) {
        steps.forEach((s, i) => { steps[i] = Math.min(limit, Math.max(-limit, s)) })
        const rest = total - steps.reduce((sum, s) => sum + s, 0)
        if (Math.abs(rest) < 1e-3) break
        const free = steps.filter(s => rest > 0 ? s < limit : s > -limit).length
        // steeper than allowed even on average
        if (!free) { steps.fill(total / n); break }
        steps.forEach((s, i) => { if (rest > 0 ? s < limit : s > -limit) steps[i] = s + rest / free })
    }
    for (let i = 0; i < n - 1; i++) part[i + 1] = part[i] + steps[i]
}

const correctProfile = (profile: Float64Array, dist: Float64Array, t0: number, corrections: Correction[]) => {
    if (corrections.some(c => c.kind === 'climb-start' || c.kind === 'climb-end')) {
        const original = profile.slice(), source = climbShift(corrections, dist, t0)
        for (let i = 0; i < profile.length; i++) profile[i] = lookup(original, source(i * BIN) / BIN)
    }
    const bin = (t: number) => Math.min(profile.length - 1, Math.max(0, Math.round(lookup(dist, t - t0) / BIN)))
    for (const c of corrections) {
        if (c.kind === 'ele-smooth' || c.kind === 'ele-limit') {
            const a = bin(c.t0), b = bin(c.t1)
            if (b - a < 3) continue
            if (c.kind === 'ele-limit') { limitGradient(profile.subarray(a, b + 1), c.max / 100 * BIN); continue }
            const smooth = smoothBins(profile, new Float64Array(profile.length).fill(1), Math.max(BIN, c.length / 3))
            const edge = Math.max(1, Math.min((b - a) / 3, 10))
            for (let i = a; i <= b; i++) profile[i] += (smooth[i] - profile[i]) * Math.min(1, (i - a) / edge, (b - i) / edge)
            continue
        }
        if (c.kind !== 'ele-linear' && c.kind !== 'ele-shift') continue
        const a = bin(c.t0), b = bin(c.t1)
        if (b - a < 2) continue
        const from = profile[a], to = profile[b]
        for (let i = a; i <= b; i++) {
            const u = (i - a) / (b - a)
            if (c.kind === 'ele-linear') profile[i] = from + (to - from) * u
            else profile[i] += c.delta * (0.5 - 0.5 * Math.cos(2 * Math.PI * u))
        }
    }
}

export const buildTrack = (recording: TrackPoint[], settings: TrackSettings, corrections: Correction[] = [], terrain?: TerrainSample[]): RideTrack => {
    if (recording.length < 2) throw new Error('Track has too few points')

    const plane = new LocalPlane(recording[0].lat, recording[0].lng)
    const rx = recording.map(p => plane.x(p.lng)), ry = recording.map(p => plane.y(p.lat))
    const wrong = findOutliers(recording.map(p => p.t), rx, ry)
    const points = recording.filter((_, i) => !wrong.has(i))
    const px = rx.filter((_, i) => !wrong.has(i)), py = ry.filter((_, i) => !wrong.has(i))
    const t0 = points[0].t
    const n = Math.max(2, Math.floor(points.at(-1)!.t - t0) + 1)
    const x = new Float64Array(n), y = new Float64Array(n)

    const gaps: Interval[] = []
    let outliers = wrong.size
    let prevEnd: { t: number, x: number, y: number } | undefined

    for (let from = 0; from < points.length;) {
        let to = from + 1
        while (to < points.length && points[to].t - points[to - 1].t <= MAX_BRIDGE) to++

        const ts = points.slice(from, to).map(p => p.t)
        const run = smoothRun(ts, px.slice(from, to), py.slice(from, to), settings.gpsNoise)
        outliers += run.outliers
        const first = run.states[0], last = run.states.at(-1)!

        if (prevEnd) {
            gaps.push({ t0: prevEnd.t, t1: ts[0] })
            for (let i = Math.max(0, Math.ceil(prevEnd.t - t0)); i < n && t0 + i <= ts[0]; i++) {
                const u = (t0 + i - prevEnd.t) / (ts[0] - prevEnd.t)
                x[i] = prevEnd.x + (first[0] - prevEnd.x) * u
                y[i] = prevEnd.y + (first[2] - prevEnd.y) * u
            }
        }
        let k = 0
        for (let i = Math.ceil(ts[0] - t0); i < n && t0 + i <= ts.at(-1)!; i++) {
            while (k < ts.length - 2 && ts[k + 1] < t0 + i) k++
            const a = run.states[k], b = run.states[Math.min(k + 1, ts.length - 1)]
            const dt = (ts[k + 1] ?? ts[k] + 1) - ts[k], u = (t0 + i - ts[k]) / dt
            x[i] = hermite(a[0], a[1], b[0], b[1], dt, u)
            y[i] = hermite(a[2], a[3], b[2], b[3], dt, u)
        }
        prevEnd = { t: ts.at(-1)!, x: last[0], y: last[2] }
        from = to
    }

    correctPositions(x, y, t0, corrections)
    const { dist, speed } = accumulate(x, y)

    const recorded = removeEleSpikes(recording)
    const hasElevation = recorded.length > 1
    const bins = Math.max(2, Math.ceil(dist[n - 1] / BIN) + 1)
    const sigma = Math.max(BIN, settings.eleSmoothing / 3)
    let profile: Float64Array = hasElevation ? buildProfile(recorded, dist, t0, bins, sigma) : new Float64Array(bins)

    if (terrain?.length && (settings.eleSource !== 'recorded' || !hasElevation)) {
        const ground = buildProfile(terrain, dist, t0, bins, Math.max(sigma, 40))
        if (settings.eleSource === 'combined' && hasElevation) {
            // short term from the barometer, long term from the terrain model
            const diff = ground.map((e, i) => e - profile[i])
            const drift = smoothBins(diff, new Float64Array(bins).fill(1), 400)
            profile = profile.map((e, i) => e + drift[i])
        }
        else profile = ground
    }
    correctProfile(profile, dist, t0, corrections)

    const ele = new Float64Array(n), lat = new Float64Array(n), lng = new Float64Array(n)
    for (let i = 0; i < n; i++) {
        ele[i] = lookup(profile, dist[i] / BIN)
        lat[i] = plane.lat(y[i])
        lng[i] = plane.lng(x[i])
    }

    let rawDistance = 0
    for (let i = 1; i < rx.length; i++) rawDistance += Math.hypot(rx[i] - rx[i - 1], ry[i] - ry[i - 1])

    return {
        t0, t1: t0 + n - 1, lat, lng, ele, dist, speed, profile, gaps,
        stats: {
            rawDistance, distance: dist[n - 1], outliers, hasElevation,
            rawAscent: ascentOf(recording.filter(p => p.ele !== undefined).map(p => p.ele!)), ascent: ascentOf(profile)
        }
    }
}

export const sampleTrack = (track: RideTrack, t: number) => {
    const pos = t - track.t0
    return {
        t, lat: lookup(track.lat, pos), lng: lookup(track.lng, pos), ele: lookup(track.ele, pos),
        dist: lookup(track.dist, pos), speed: lookup(track.speed, pos)
    }
}

/** ride time at which the (nearest) position is passed; with several passes the one closest to `near` wins */
export const nearestTime = (track: RideTrack, lat: number, lng: number, near?: number): number => {
    const plane = new LocalPlane(lat, lng)
    let best = 0, bestScore = Infinity
    for (let i = 0; i < track.lat.length; i++) {
        const d = Math.hypot(plane.x(track.lng[i]), plane.y(track.lat[i]))
        const score = d + (near === undefined ? 0 : Math.min(20, Math.abs(track.t0 + i - near) / 60))
        if (score < bestScore) { bestScore = score; best = i }
    }
    return track.t0 + best
}

/** percent, measured over `length` metres around the distance */
export const gradientAt = (track: RideTrack, dist: number, length = 30): number => {
    const { profile } = track, end = (profile.length - 1) * BIN
    const a = Math.max(0, Math.min(dist - length / 2, end - length)), b = Math.min(end, a + length)
    return b > a ? (lookup(profile, b / BIN) - lookup(profile, a / BIN)) / (b - a) * 100 : 0
}

export const timeAtDistance = (track: RideTrack, dist: number): number => {
    let low = 0, high = track.dist.length - 1
    while (high - low > 1) {
        const mid = (low + high) >> 1
        if (track.dist[mid] < dist) low = mid
        else high = mid
    }
    const step = track.dist[high] - track.dist[low]
    return track.t0 + low + (step > 0 ? Math.min(1, Math.max(0, (dist - track.dist[low]) / step)) : 0)
}

/**
 * The user sees in the video that a climb starts/ends at `t`: looks for the bend in the profile that is meant.
 * Undefined if there is none close by.
 */
export const markClimb = (track: RideTrack, corrections: Correction[], t: number, edge: 'start' | 'end'): NewCorrection | undefined => {
    const at = sampleTrack(track, t).dist, end = (track.profile.length - 1) * BIN
    let best = { d: at, score: 0, bend: 0 }
    for (let d = Math.max(0, at - 300); d <= Math.min(end, at + 300); d += BIN) {
        const after = gradientAt(track, d + 40, 80), before = gradientAt(track, d - 40, 80)
        const bend = edge === 'start' ? after - before : before - after
        const score = bend * Math.exp(-(((d - at) / 200) ** 2))
        if (score > best.score) best = { d, score, bend }
    }
    if (best.bend < 0.8) return undefined
    // marks that exist already have shifted the profile
    const source = climbShift(corrections, track.dist, track.t0)(best.d)
    return { kind: edge === 'start' ? 'climb-start' : 'climb-end', t, from: timeAtDistance(track, source) }
}
