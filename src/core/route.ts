import { distanceBetween } from './geo'
import { escapeXml } from './gpx'
import type { Join } from './suggest'
import type { Placement } from './sync'
import { type RideTrack, sampleTrack } from './track'
import type { Candidate, Interval } from './types'

export interface Fps { num: number, den: number }

/** A part of a source file that goes into the video */
export interface Piece {
    path: string
    /** seconds within the file */
    start: number
    frames: number
    /** ride time of the first frame */
    t: number
    /** the position changes here and Incyclist has to know: a <cut> in the XML */
    marker?: boolean
}

export interface RoutePoint {
    /** milliseconds within the video */
    ms: number
    lat: number
    lng: number
    ele: number
    /** metres, as Incyclist calculates them from the positions */
    distance: number
    /** ride time */
    t: number
    cut: boolean
}

export interface Route {
    distance: number
    ascent: number
    duration: number
    frames: number
    points: RoutePoint[]
}

/** Incyclist uses a slightly larger earth */
const incyclistDistance = (a: { lat: number, lng: number }, b: { lat: number, lng: number }) => distanceBetween(a, b) * 6378.1 / 6371.0088
/** Incyclist ignores points that are closer than 1 m to the previous one */
const MIN_STEP = 1.2
const RATES: Fps[] = [{ num: 24000, den: 1001 }, { num: 24, den: 1 }, { num: 25, den: 1 }, { num: 30000, den: 1001 }, { num: 30, den: 1 }]

/** Incyclist changes the playback speed all the time, so more than 30 fps only costs decoder performance, unless the user wants it */
export const outputFps = (source: number, wanted = 0): Fps => {
    let fps = source || 30
    // more frames than there are would only be copies
    if (wanted && wanted <= fps * 1.01) return wanted % 25 && Math.abs(fps - Math.round(fps)) > 0.01 ? { num: wanted * 1000, den: 1001 } : { num: wanted, den: 1 }
    while (fps > 35) fps /= 2
    return RATES.reduce((best, r) => Math.abs(r.num / r.den - fps) < Math.abs(best.num / best.den - fps) ? r : best)
}

export const planPieces = (kept: Interval[], placements: Placement[], fps: Fps, joins: Join[] = []): Piece[] => {
    const rate = fps.num / fps.den
    const pieces: Piece[] = []
    for (const [i, k] of kept.entries()) {
        let t = k.t0, marker = !!joins[i - 1]?.marker
        for (const { rec, t0 } of placements) {
            for (const ch of rec.chapters) {
                const from = t0 + ch.start, to = from + ch.duration
                if (to <= t || from >= k.t1) continue
                const a = Math.max(t, from), b = Math.min(k.t1, to)
                const frames = Math.floor((b - a) * rate + 1e-6)
                if (frames > 0) { pieces.push({ path: ch.path, start: a - from, frames, t: a, marker }); marker = false }
                t = b
            }
        }
    }
    return pieces
}

/**
 * One point per second of the video. Incyclist takes distances and speeds from these points, so they have to follow its rules:
 * a cut must be at the time of a point, and the distance across a cut results from the speed behind it.
 */
export const buildRoute = (pieces: Piece[], track: RideTrack, fps: Fps): Route => {
    const rate = fps.num / fps.den
    const points: RoutePoint[] = []
    let frames = 0

    pieces.forEach((piece, index) => {
        const start = frames / rate, duration = piece.frames / rate, isLast = index === pieces.length - 1
        const times: number[] = []
        for (let s = 0; s < duration - 0.5; s++) times.push(s)
        if (isLast) times.push(duration)
        times.forEach((s, i) => {
            const { lat, lng, ele } = sampleTrack(track, piece.t + s)
            const point: RoutePoint = { ms: Math.round((start + s) * 1000), lat, lng, ele, distance: 0, t: piece.t + s, cut: false }
            const previous = points.at(-1)
            const step = previous ? distanceBetween(previous, point) : Infinity
            if (step >= MIN_STEP) points.push({ ...point, cut: !!piece.marker && i === 0 && !!previous })
            // standing at the end of a piece: the last point has to be there, otherwise the time until the cut would count as riding
            else if (i === times.length - 1 && points.length > 1 && !previous!.cut) points[points.length - 1] = { ...point, cut: false }
        })
        frames += piece.frames
    })

    const seconds = (a: RoutePoint, b: RoutePoint) => (b.ms - a.ms) / 1000
    let ascent = 0
    points.forEach((p, i) => {
        if (!i) return
        const previous = points[i - 1], next = points[i + 1]
        if (p.cut && !next) p.cut = false
        p.distance = previous.distance + (p.cut ? incyclistDistance(p, next) / seconds(p, next) * seconds(previous, p) : incyclistDistance(previous, p))
        if (!p.cut) ascent += Math.max(0, p.ele - previous.ele)
    })
    const distance = points.at(-1)?.distance ?? 0
    if (distance < 20) throw new Error('The candidate is too short')
    return { distance, ascent, duration: frames / rate, frames, points }
}

/** first point of the route that is not before the ride time */
export const pointAtRideTime = (route: Route, t: number): RoutePoint => route.points.find(p => p.t >= t) ?? route.points.at(-1)!

/** File names are used in URLs by Incyclist, therefore plain ASCII only */
export const fileBase = (name: string): string => {
    const plain = name.replaceAll('ß', 'ss').replaceAll(/[äöüÄÖÜ]/g, c => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' })[c]!)
        .normalize('NFD').replaceAll(/[\u0300-\u036f]/g, '')
    return plain.replaceAll(/[^A-Za-z0-9]+/g, '_').replaceAll(/^_+|_+$/g, '') || 'route'
}

/** Names must be unique within one export */
export const fileBases = (candidates: Pick<Candidate, 'name' | 'country'>[]): string[] => {
    const used = new Set<string>()
    return candidates.map(c => {
        const base = `${c.country ? c.country + '_' : ''}${fileBase(c.name)}`
        let name = base
        for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}_${i}`
        used.add(name.toLowerCase())
        return name
    })
}

/** Incyclist compares the time of a cut with the time of the point for equality: it must not change by rounding */
export const cutTime = (ms: number): string => {
    const parse = (s: string) => { const [h, m, sec] = s.split(':').map(Number); return sec + m * 60 + h * 3600 }
    const text = (h: number, m: number, rest: number) => `${h}:${String(m).padStart(2, '0')}:${(rest / 1000).toFixed(3).padStart(6, '0').replace(/\.000$/, '')}`
    const nice = text(Math.floor(ms / 3600_000), Math.floor(ms / 60_000) % 60, ms % 60_000)
    return parse(nice) === ms / 1000 ? nice : text(0, 0, ms)
}

export interface RouteDescription {
    id: string
    title: string
    /** name of all files, without extension */
    base: string
    preview: string
    country: string
    description: string
    next?: string
    parts: { name: string, start: number, end: number }[]
}

/** The points of this format are in the GPX file next to it */
export const toRouteXml = (d: RouteDescription, route: Route, fps: Fps): string => {
    const tag = (name: string, value: string | number) => `\t<${name}>${escapeXml(String(value))}</${name}>`
    const list = (name: string, items: string[]) => items.length ? [`\t<${name}>`, ...items.map(i => `\t\t${i}`), `\t</${name}>`] : []
    return [
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<gpx-import>',
        tag('name', d.base),
        tag('id', d.id),
        ...(d.country ? [tag('country', d.country)] : []),
        tag('title', d.title),
        ...(d.description ? [tag('description1', d.description)] : []),
        tag('video-file-path', `${d.base}.mp4`),
        tag('gpx-file-path', `${d.base}.gpx`),
        tag('preview', d.preview),
        ...(d.next ? [tag('next-video', d.next)] : []),
        tag('framerate', (fps.num / fps.den).toFixed(6)),
        tag('start-frame', 0),
        tag('end-frame', route.frames),
        ...list('cuts', route.points.filter(p => p.cut).map(p => `<cut time="${cutTime(p.ms)}" />`)),
        ...list('segments', d.parts.map(p => `<segment name="${escapeXml(p.name)}" start="${Math.round(p.start)}" end="${Math.round(p.end)}" />`)),
        '</gpx-import>', ''
    ].join('\n')
}

/** The time in the GPX file is the time within the video, a new track segment starts at every cut */
export const toRouteGpx = (title: string, route: Route): string => {
    const start = Math.floor(route.points[0].t) * 1000
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="Incyclist Video Studio" xmlns="http://www.topografix.com/GPX/1/1">',
        `<metadata><name>${escapeXml(title)}</name></metadata>`,
        `<trk><name>${escapeXml(title)}</name><trkseg>`,
        ...route.points.map(p => `${p.cut ? '</trkseg><trkseg>\n' : ''}<trkpt lat="${p.lat.toFixed(8)}" lon="${p.lng.toFixed(8)}"><ele>${p.ele.toFixed(3)}</ele><time>${new Date(start + p.ms).toISOString()}</time></trkpt>`),
        '</trkseg></trk>', '</gpx>', ''
    ].join('\n')
}
