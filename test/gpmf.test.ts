/** Telemetry of cameras that write the GPS in one or two formats, with small payloads built here */
import { expect, test } from 'vitest'
import { parseTelemetry } from '../src/core/gpmf'

const klv = (key: string, type: string, size: number, repeat: number, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.write(key, 0, 'latin1'); head[4] = type ? type.charCodeAt(0) : 0; head[5] = size; head.writeUInt16BE(repeat, 6)
    return Buffer.concat([head, data, Buffer.alloc((4 - data.length % 4) % 4)])
}
const nest = (key: string, ...items: Buffer[]) => { const data = Buffer.concat(items); return klv(key, '', 4, data.length / 4, data) }
const longs = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeInt32BE(x, i * 4)); return b }
const shorts = (...v: number[]) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16BE(x, i * 2)); return b }

const TIME = Date.UTC(2026, 5, 1, 10, 0, 0) / 1000
const days = Math.floor((TIME - Date.UTC(2000, 0, 1) / 1000) / 86400)

const gps5 = (fix: number) => nest('STRM', klv('GPSF', 'L', 4, 1, longs(fix)), klv('GPSU', 'U', 16, 1, Buffer.from('260601100000.000')), klv('GPSP', 'S', 2, 1, shorts(150)),
    klv('SCAL', 'l', 4, 5, longs(1e7, 1e7, 1000, 1000, 100)), klv('GPS5', 'l', 20, 3, longs(...[0, 1, 2].flatMap(() => [50e7, 8e7, 200_000, 5000, 500]))))
const gps9 = (fix: number) => nest('STRM', klv('TYPE', 'c', 1, 9, Buffer.from('lllllllSS')), klv('SCAL', 'l', 4, 9, longs(1e7, 1e7, 1000, 1000, 100, 1, 1000, 100, 1)),
    klv('GPS9', '?', 32, 2, Buffer.concat([0, 100].map(ms => Buffer.concat([longs(51e7, 9e7, 200_000, 5000, 500, days, 10 * 3600_000 + ms), shorts(150, fix)])))))
const parse = (...streams: Buffer[]) => parseTelemetry(nest('DEVC', ...streams))

test.each([
    ['GPS5 only', [gps5(3)], 50, 3],
    ['GPS9 only', [gps9(3)], 51, 2],
    ['GPS5 before GPS9 (Hero 11)', [gps5(3), gps9(3)], 51, 2],
    ['GPS9 before GPS5', [gps9(3), gps5(3)], 51, 2],
    ['GPS9 without a fix, GPS5 has one', [gps5(3), gps9(0)], 50, 3]
])('%s', (_, streams, lat, samples) => {
    const { gps, utc } = parse(...streams)
    expect(gps.map(p => p.lat)).toEqual(Array(samples).fill(lat))
    expect(utc).toBeCloseTo(TIME, 2)
    expect(gps.every(p => p.fix === 3 && p.dop === 1.5)).toBe(true)
})

test('no fix at all: nothing that could be used', () => {
    for (const streams of [[gps5(0), gps9(0)], [gps9(0), gps5(0)], [gps9(0)]]) {
        const { gps } = parse(...streams)
        expect(new Set(gps.map(p => p.lat)).size).toBe(1)
        expect(gps.some(p => p.fix >= 2)).toBe(false)
    }
    expect(parse(gps9(0)).utc).toBeUndefined()
})
