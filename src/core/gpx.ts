import { XMLParser } from 'fast-xml-parser'
import type { TrackPoint } from './types'

export interface GpxTrack { name?: string, points: TrackPoint[] }

const asArray = <T>(v: T | T[] | undefined): T[] => v === undefined ? [] : Array.isArray(v) ? v : [v]

export const parseGpx = (xml: string): GpxTrack => {
    const parser = new XMLParser({
        ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, removeNSPrefix: true
    })
    const gpx = parser.parse(xml.replace(/^\uFEFF/, ''))?.gpx
    if (!gpx) throw new Error('Not a GPX file')

    const points: TrackPoint[] = []
    let untimed = 0
    for (const trk of asArray(gpx.trk)) {
        for (const seg of asArray(trk?.trkseg)) {
            for (const p of asArray<any>(seg?.trkpt)) {
                const lat = Number(p.lat), lng = Number(p.lon), t = Date.parse(p.time) / 1000
                if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue
                if (!Number.isFinite(t)) { untimed++; continue }
                const ele = Number.parseFloat(p.ele)
                points.push({ t, lat, lng, ele: Number.isFinite(ele) ? ele : undefined })
            }
        }
    }
    if (points.length < 2)
        throw new Error(untimed ? 'The GPX file has no timestamps - a recorded activity is needed, not a planned route' : 'The GPX file contains no track')

    points.sort((a, b) => a.t - b.t)
    return {
        name: asArray(gpx.trk)[0]?.name?.toString() ?? gpx.metadata?.name?.toString(),
        points: points.filter((p, i) => i === 0 || p.t > points[i - 1].t)
    }
}

export const escapeXml = (s: string) => s
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export const toGpx = (name: string, points: TrackPoint[]): string => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Incyclist Video Studio" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <trk><name>${escapeXml(name)}</name><trkseg>`,
    ...points.map(p => `    <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lng.toFixed(7)}"><ele>${(p.ele ?? 0).toFixed(2)}</ele><time>${new Date(p.t * 1000).toISOString()}</time></trkpt>`),
    '  </trkseg></trk>', '</gpx>', ''
].join('\n')
