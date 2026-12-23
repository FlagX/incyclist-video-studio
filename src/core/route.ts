import type { ExportSettings, Interval, Segment, TrackPoint } from './types'
import type { Placement } from './sync'
import { type RideTrack, sampleTrack } from './track'
import { escapeXml } from './gpx'

export interface Fps { num: number, den: number }

/** A part of a source file that goes into the video */
export interface Piece {
    path: string
    /** seconds within the file */
    start: number
    frames: number
    /** ride time of the first frame */
    t: number
}

export interface Route {
    distance: number
    ascent: number
    duration: number
    points: { distance: number, lat: number, lng: number, ele: number, t: number }[]
    mappings: { distance: number, frame: number }[]
}

const POINT_STEP = 5
const RATES: Fps[] = [{ num: 24000, den: 1001 }, { num: 24, den: 1 }, { num: 25, den: 1 }, { num: 30000, den: 1001 }, { num: 30, den: 1 }]

/** Incyclist changes the playback speed all the time, so more than 30 fps only costs decoder performance */
export const outputFps = (source: number): Fps => {
    let fps = source || 30
    while (fps > 35) fps /= 2
    return RATES.reduce((best, r) => Math.abs(r.num / r.den - fps) < Math.abs(best.num / best.den - fps) ? r : best)
}

export const planPieces = (kept: Interval[], placements: Placement[], fps: Fps): Piece[] => {
    const rate = fps.num / fps.den
    const pieces: Piece[] = []
    for (const k of kept) {
        let t = k.t0
        for (const { rec, t0 } of placements) {
            for (const ch of rec.chapters) {
                const from = t0 + ch.start, to = from + ch.duration
                if (to <= t || from >= k.t1) continue
                const a = Math.max(t, from), b = Math.min(k.t1, to)
                const frames = Math.floor((b - a) * rate + 1e-6)
                if (frames > 0) pieces.push({ path: ch.path, start: a - from, frames, t: a })
                t = b
            }
        }
    }
    return pieces
}

/** Derives distances, elevations and the relation video frame <-> distance from the pieces that are really in the video */
export const buildRoute = (pieces: Piece[], track: RideTrack, fps: Fps): Route => {
    const rate = fps.num / fps.den
    const knots: { d: number, frame: number, t: number, lift: number }[] = []
    let distance = 0, frame = 0, lift = 0

    for (const piece of pieces) {
        const duration = piece.frames / rate
        const start = sampleTrack(track, piece.t), end = sampleTrack(track, piece.t + duration)
        // the road continues at the elevation at which the previous piece ended: skipping a part must not create a wall
        if (knots.length) {
            const last = knots.at(-1)!
            lift = sampleTrack(track, last.t).ele + last.lift - start.ele
        }
        const steps = Math.max(1, Math.ceil(duration * 2))
        for (let i = 0; i <= steps; i++) {
            const t = piece.t + duration * i / steps
            knots.push({ d: distance + sampleTrack(track, t).dist - start.dist, frame: frame + piece.frames * i / steps, t, lift })
        }
        distance += end.dist - start.dist
        frame += piece.frames
    }

    const total = Math.floor(distance)
    if (total < 2 * POINT_STEP) throw new Error('The segment is too short')

    let k = 0
    /** must be called with increasing distances */
    const at = (d: number) => {
        while (k < knots.length - 2 && knots[k + 1].d <= d) k++
        const a = knots[k], b = knots[k + 1]
        const u = b.d > a.d ? Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d))) : 0
        // positions of two pieces must not be mixed
        const same = a.lift === b.lift && b.t - a.t < 1
        return { frame: a.frame + (b.frame - a.frame) * u, t: same ? a.t + (b.t - a.t) * u : a.t, lift: a.lift }
    }

    const points: Route['points'] = [], mappings: Route['mappings'] = []
    let ascent = 0
    let lastMapped = -Infinity
    for (let d = 0; d <= total; d++) {
        const isEnd = d === 0 || d === total
        const isPoint = isEnd || (d % POINT_STEP === 0 && total - d >= POINT_STEP / 2)
        if (!isPoint) continue
        const pos = at(d)
        const s = sampleTrack(track, pos.t)
        const ele = s.ele + pos.lift
        if (points.length) ascent += Math.max(0, ele - points.at(-1)!.ele)
        points.push({ distance: d, lat: s.lat, lng: s.lng, ele, t: pos.t })

        // frames and metres are integers: a fast ride needs longer steps to get precise speeds
        const step = s.speed > 3 ? 20 : POINT_STEP
        const frame = Math.round(pos.frame)
        if (isEnd || (d - lastMapped >= step && total - d >= POINT_STEP)) {
            if (frame > (mappings.at(-1)?.frame ?? -1)) {
                mappings.push({ distance: d, frame })
                lastMapped = d
            }
        }
    }
    return { distance: total, ascent, duration: frame / rate, points, mappings }
}

/** File names are used in URLs by Incyclist, therefore plain ASCII only */
export const fileBase = (name: string): string => {
    const plain = name.replaceAll('ß', 'ss').replaceAll(/[äöüÄÖÜ]/g, c => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' })[c]!)
        .normalize('NFD').replaceAll(/[\u0300-\u036f]/g, '')
    return plain.replaceAll(/[^A-Za-z0-9]+/g, '_').replaceAll(/^_+|_+$/g, '') || 'route'
}

/** Names must be unique within one export */
export const fileBases = (segments: Segment[], country: string): string[] => {
    const used = new Set<string>()
    return segments.map(s => {
        const base = `${country ? country + '_' : ''}${fileBase(s.name)}`
        let name = base
        for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}_${i}`
        used.add(name.toLowerCase())
        return name
    })
}

export const nextSegmentId = (segments: Segment[], index: number, s: Pick<ExportSettings, 'chain' | 'loop'>): string | undefined => {
    if (!s.chain || segments.length < 2) return undefined
    return segments[index + 1]?.id ?? (s.loop ? segments[0].id : undefined)
}

export const toRouteXml = (p: {
    route: Route, id: string, title: string, base: string, preview: string, country: string, description: string, fps: Fps, next?: string
}): string => {
    const { route } = p
    const tag = (name: string, value: string | number) => `\t<${name}>${escapeXml(String(value))}</${name}>`
    // Incyclist takes "XY_" at the beginning of the name as country code
    const name = p.country ? `${p.country}_${p.title}` : p.title.replace(/^([A-Za-z]{2})[-_]/, '$1 ')
    return [
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<kwt>',
        tag('name', name),
        tag('id', p.id),
        tag('video-file-path', `${p.base}.mp4`),
        ...(p.country ? [tag('country', p.country)] : []),
        `\t<title de="${escapeXml(p.title)}" en="${escapeXml(p.title)}" />`,
        ...(p.description ? [tag('description1', p.description)] : []),
        tag('preview', p.preview),
        ...(p.next ? [tag('next-video', p.next)] : []),
        tag('framerate', (p.fps.num / p.fps.den).toFixed(6)),
        tag('start-frame', 0),
        tag('end-frame', route.mappings.at(-1)!.frame),
        '\t<altitudes>',
        ...route.points.map(a => `\t\t<altitude distance="${a.distance}" height="${a.ele.toFixed(3)}" />`),
        '\t</altitudes>',
        '\t<mappings>',
        ...route.mappings.map(m => `\t\t<mapping frame="${m.frame}" distance="${m.distance}" />`),
        '\t</mappings>',
        '\t<positions>',
        ...route.points.map(a => `\t\t<position distance="${a.distance}" lat="${a.lat.toFixed(7)}" lon="${a.lng.toFixed(7)}" />`),
        '\t</positions>',
        '</kwt>', ''
    ].join('\n')
}

export const routeToTrackPoints = (route: Route): TrackPoint[] => {
    // cut times are removed as well: the time is the time within the video
    const first = route.points[0].t
    let m = 0
    const total = route.mappings.at(-1)!
    return route.points.map(p => {
        while (m < route.mappings.length - 2 && route.mappings[m + 1].distance <= p.distance) m++
        const a = route.mappings[m], b = route.mappings[m + 1]
        const frame = a.frame + (b.frame - a.frame) * (p.distance - a.distance) / (b.distance - a.distance)
        return { t: first + frame / total.frame * route.duration, lat: p.lat, lng: p.lng, ele: p.ele }
    })
}
