/**
 * Complete run with the files of `npm run testdata` (simulated ride, every frame carries its true time as barcode)
 * and, if available, the public GoPro samples (github.com/gopro/gpmf-parser/samples) in testdata/gopro.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { distanceBetween } from '../src/core/geo'
import { parseGpx } from '../src/core/gpx'
import { createExportJob } from '../src/core/job'
import { suggestCuts, suggestSegments } from '../src/core/suggest'
import { autoSync, placeRecordings } from '../src/core/sync'
import { buildTrack } from '../src/core/track'
import { defaultProject } from '../src/core/types'
import { type ExportedRoute, exportSegments } from '../src/main/exporter'
import { setFfmpegPath } from '../src/main/ffmpeg'
import { createProxy, measureMotion, readVideoInfo, scanVideos } from '../src/main/media'
// @ts-expect-error plain JavaScript, shared with the generator script
import { BLOCKS, decodeTime, simulate } from '../scripts/ride-model.mjs'

const root = path.resolve(import.meta.dirname, '..')
const data = process.env.TESTDATA ?? path.join(root, 'testdata')
const gopro = process.env.GOPRO_SAMPLES ?? path.join(data, 'gopro')
const lib = path.join(root, 'node_modules/incyclist-services/lib/cjs')
const require = createRequire(import.meta.url)

setFfmpegPath(ffmpeg as unknown as string)

describe.skipIf(!existsSync(path.join(gopro, 'hero5.mp4')))('GoPro samples', () => {
    test('GPS, clock and accelerometer are read', async () => {
        const files = readdirSync(gopro).filter(f => f.endsWith('.mp4')).map(f => path.join(gopro, f))
        const { recordings, errors } = await scanVideos(files)
        expect(errors).toEqual([])
        expect(recordings).toHaveLength(files.length)
        for (const rec of recordings) {
            expect(rec.motion?.source, rec.name).toBe('accelerometer')
            expect(Math.abs(rec.motion!.values.length - rec.duration), rec.name).toBeLessThan(3)
        }
        const hero5 = recordings.find(r => r.name === 'hero5.mp4')!
        expect(hero5.gps!.length).toBeGreaterThan(50)
        // Encinitas/Carlsbad, California; the camera clock was set to local time (UTC-7)
        expect(distanceBetween(hero5.gps![0], { lat: 33.127, lng: -117.327 })).toBeLessThan(500)
        expect(Math.abs(hero5.gpsStart! - hero5.created - 7 * 3600)).toBeLessThan(120)
    })
})

describe.skipIf(!existsSync(path.join(data, 'truth.json')))('simulated ride', () => {
    const ride = simulate()
    const out = mkdtempSync(path.join(os.tmpdir(), 'incyclist-test-'))
    let routes: ExportedRoute[], progress: number[] = []
    let project = defaultProject()
    let placements: ReturnType<typeof placeRecordings>

    beforeAll(async () => {
        const { recordings, errors } = await scanVideos(readdirSync(data).filter(f => f.endsWith('.MP4')).map(f => path.join(data, f)))
        expect(errors).toEqual([])
        expect(recordings.map(r => r.chapters.length)).toEqual([2, 1])

        await Promise.all(recordings.map(async rec => {
            const proxies = await Promise.all(rec.chapters.map(c => createProxy(c.path, c.duration, path.join(out, 'proxy'))))
            rec.motion = await measureMotion(proxies)
        }))
        const track = buildTrack(parseGpx(readFileSync(path.join(data, 'activity_garmin.gpx'), 'utf8')).points, project.track)
        const res = autoSync(recordings, track, () => 7200)
        expect(res.method).toBe('motion')
        placements = placeRecordings(recordings, res.sync)
        const cuts = suggestCuts(track, placements, project.stops)
        const segments = suggestSegments(track, placements, cuts, 'Testfahrt Lahn & Ohm')
        project = { ...project, cuts, segments }
        project.exportSettings = { ...project.exportSettings, height: 720, quality: 'small', country: 'DE', writeGpx: true }
        routes = await exportSegments(createExportJob(project, placements, track, path.join(out, 'export')), p => progress.push(p.progress))
    }, 180_000)

    afterAll(() => rmSync(out, { recursive: true, force: true }))

    test('synchronises within a second', () => {
        placements.forEach((p, i) => expect(Math.abs(p.t0 - ride.clips[i].t0)).toBeLessThan(1.5))
    })

    test('writes XML, MP4 and preview per segment and nothing else', () => {
        expect(readdirSync(path.join(out, 'export')).sort()).toEqual([
            'DE_Testfahrt_Lahn_Ohm_1.mp4', 'DE_Testfahrt_Lahn_Ohm_1.xml', 'DE_Testfahrt_Lahn_Ohm_1_preview.jpg',
            'DE_Testfahrt_Lahn_Ohm_2.mp4', 'DE_Testfahrt_Lahn_Ohm_2.xml', 'DE_Testfahrt_Lahn_Ohm_2_preview.jpg', 'gpx'])
        expect(Math.max(...progress)).toBe(1)
    })

    /** loads the exported file with the code of the Incyclist app */
    const importRoute = async (file: string) => {
        const { getBindings } = require(path.join(lib, 'api'))
        getBindings().path = path
        getBindings().fs = { existsFile: async (f: string) => existsSync(f) }
        getBindings().loader = { open: async (info: any) => ({ data: readFileSync(info.filename) }) }
        const { KWTParser } = require(path.join(lib, 'routes/base/parsers/kwt'))
        const base = path.basename(file)
        return await new KWTParser().import({ type: 'file', filename: file, name: base, base, ext: 'xml', dir: path.dirname(file), delimiter: '/' })
    }

    test('Incyclist imports the routes', async () => {
        const [first, second] = await Promise.all(routes.map(r => importRoute(r.xml)))
        expect(first.data).toMatchObject({
            id: project.segments[0].id, title: 'Testfahrt Lahn & Ohm 1', country: 'DE', videoFormat: 'mp4', hasVideo: true, hasGpx: true, distance: routes[0].distance
        })
        expect(first.data.previewUrl).toContain('DE_Testfahrt_Lahn_Ohm_1_preview.jpg')
        expect(first.data.videoUrl).toContain('DE_Testfahrt_Lahn_Ohm_1.mp4')
        expect(first.details.video.next).toBe(second.data.id)
        expect(second.details.video.next).toBeUndefined()
        for (const { details } of [first, second])
            for (const p of details.points) expect(Math.abs(p.slope)).toBeLessThan(25)
    })

    test('position in the route fits to the picture for the whole video', async () => {
        const { VideoSyncHelper } = require(path.join(lib, 'video/VideoSyncHelper'))
        for (const route of routes) {
            const { data: description, details } = await importRoute(route.xml)
            const helper = new VideoSyncHelper({ description, details, points: details.points }, 0, {})
            const info = await readVideoInfo(route.video)
            expect(info.video!.frames / info.video!.fps).toBeCloseTo(route.duration, 1)

            // read the barcode of one frame per second
            const raw = execFileSync(ffmpeg as unknown as string, ['-v', 'error', '-i', route.video, '-vf', `select='not(mod(n,30))',crop=iw:4:0:6,scale=${BLOCKS * 8}:1:flags=area,format=gray`,
                '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 })
            const errors: number[] = [], jumps: number[] = []
            let last: number | undefined
            for (let i = 0; i < raw.length / (BLOCKS * 8); i++) {
                const bits = Array.from({ length: BLOCKS }, (_, b) => raw[i * BLOCKS * 8 + b * 8 + 4] > 128 ? 1 : 0)
                const t = decodeTime(bits)
                expect(t, `barcode of frame ${i * 30}`).toBeDefined()
                const videoTime = i * 30 * 1001 / 30000
                const distance = helper.getPositionByVideoTime(videoTime)
                const point = details.points.reduce((b: any, p: any) => Math.abs(p.routeDistance - distance) < Math.abs(b.routeDistance - distance) ? p : b)
                errors.push(distanceBetween(point, ride.at(t)))
                if (last !== undefined && t! - last > 2) jumps.push(t! - last)
                last = t
                expect(ride.at(t).v, 'no standing bike in the video').toBeGreaterThan(0.3)
            }
            errors.sort((a, b) => a - b)
            console.info(`${path.basename(route.video)}: ${route.distance} m, ${errors.length} s, ${jumps.length} cuts, position error median ${errors[errors.length >> 1].toFixed(1)} m, max ${errors.at(-1)!.toFixed(1)} m`)
            expect(errors[errors.length >> 1]).toBeLessThan(10)
            expect(errors.at(-1)!).toBeLessThan(25)
        }
    }, 60_000)
})
