import { createHash } from 'node:crypto'
import { type FileHandle, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { groupChapters, lrvNames, type ScannedFile } from '../core/chapters'
import { parseTelemetry } from '../core/gpmf'
import { type ByteSource, type Mp4Info, readMp4 } from '../core/mp4'
import type { MotionSignal, Recording, TrackPoint } from '../core/types'
import { runDecoding, runFfmpeg } from './ffmpeg'

const withFile = async <T>(file: string, fn: (src: ByteSource) => Promise<T>): Promise<T> => {
    const handle: FileHandle = await open(file, 'r')
    try {
        const { size } = await handle.stat()
        return await fn({
            size,
            read: async (offset, length) => {
                const buffer = Buffer.alloc(length)
                const { bytesRead } = await handle.read(buffer, 0, length, offset)
                return buffer.subarray(0, bytesRead)
            }
        })
    }
    finally { await handle.close() }
}

export const readVideoInfo = (file: string): Promise<Mp4Info> => withFile(file, readMp4)

const findLrv = async (file: string, duration: number): Promise<string | undefined> => {
    for (const name of lrvNames(file)) {
        if (name === file) continue
        try {
            const { video } = await readVideoInfo(name)
            if (video?.codec === 'avc1' && Math.abs(video.duration - duration) < 0.5) return name
        }
        catch { /* does not exist or is damaged */ }
    }
    return undefined
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]

/** GPS and accelerometer of the camera */
const readTelemetry = async (rec: Recording): Promise<void> => {
    const gps: TrackPoint[] = [], starts: number[] = [], vibration: number[] = []
    let complete = true
    for (const chapter of rec.chapters) {
        await withFile(chapter.path, async src => {
            const samples = (await readMp4(src)).telemetry
            if (!samples?.length) { complete = false; return }
            for (const s of samples) {
                const data = parseTelemetry(await src.read(s.offset, s.size))
                const time = chapter.start + s.time
                if (data.vibration === undefined) complete = false
                else {
                    // payloads last 1.001 s: write to all the seconds they cover
                    for (let i = Math.round(time); i <= Math.round(time + s.duration) - 1 || i === Math.round(time); i++) vibration[i] = data.vibration
                }
                const good = data.gps.filter(p => p.fix >= 2 && p.dop < 8)
                if (!good.length) continue
                if (data.utc !== undefined) starts.push(data.utc - time)
                data.gps.forEach((p, i) => {
                    // 2 positions per second are plenty for the synchronisation
                    if (p.fix >= 2 && p.dop < 8 && i % Math.max(1, Math.floor(data.gps.length / 2)) === 0)
                        gps.push({ t: time + s.duration * i / data.gps.length, lat: p.lat, lng: p.lng, ele: p.ele })
                })
            }
        })
    }
    if (starts.length >= 5) {
        rec.gps = gps
        rec.gpsStart = median(starts)
    }
    if (complete && vibration.length > 5) {
        for (let i = 0; i < vibration.length; i++) vibration[i] ??= vibration[i - 1] ?? 0
        rec.motion = { source: 'accelerometer', values: vibration }
    }
}

const USABLE = /\.(mp4|mov|gpx)$/i

/** Replaces folders by the videos and GPX files in them, e.g. the memory card of the camera. LRV files are found by the name of their video. */
export const expandFolders = async (paths: string[], depth = 3): Promise<string[]> => {
    const lists = await Promise.all(paths.map(async p => {
        if (!(await stat(p)).isDirectory()) return USABLE.test(p) ? [p] : []
        const names = (await readdir(p)).filter(n => !n.startsWith('.')).sort()
        // something that cannot be read must not prevent the others
        return depth > 0 ? (await Promise.all(names.map(n => expandFolders([path.join(p, n)], depth - 1).catch(() => [])))).flat() : []
    }))
    return lists.flat()
}

export interface ScanResult { recordings: Recording[], errors: { file: string, message: string }[] }

export const scanVideos = async (files: string[]): Promise<ScanResult> => {
    const scanned: ScannedFile[] = [], errors: ScanResult['errors'] = []
    for (const file of new Set(files)) {
        try {
            const { video, created } = await readVideoInfo(file)
            if (!video || !video.frames) throw new Error('No video track')
            const { duration, fps, width, height, codec } = video
            scanned.push({ path: file, created, duration, fps, width, height, codec, lrv: await findLrv(file, duration) })
        }
        catch (err) { errors.push({ file, message: (err as Error).message }) }
    }
    const recordings = groupChapters(scanned)
    for (const rec of recordings) {
        try { await readTelemetry(rec) }
        catch (err) { errors.push({ file: rec.name, message: `GPS: ${(err as Error).message}` }) }
    }
    return { recordings, errors }
}

const exists = async (file: string) => { try { return (await stat(file)).size > 0 } catch { return false } }

const running = new Map<string, Promise<string>>()

/** Small H.264 copy with many key frames, so that the editor can seek quickly */
export const createProxy = async (file: string, duration: number, dir: string, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<string> => {
    const { size, mtimeMs } = await stat(file)
    const target = path.join(dir, createHash('sha1').update(`${file}|${size}|${mtimeMs}`).digest('hex') + '.mp4')
    // two processes must not write the same file
    const job = running.get(target) ?? encodeProxy(file, duration, target, dir, onProgress, signal).finally(() => running.delete(target))
    running.set(target, job)
    return job
}

const encodeProxy = async (file: string, duration: number, target: string, dir: string, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<string> => {
    if (await exists(target)) return target

    await mkdir(dir, { recursive: true })
    const temp = target.replace(/\.mp4$/, '.part.mp4')
    const codec = (await readVideoInfo(file)).video?.codec
    const encode = () => runDecoding(codec, decoder => ['-y', ...decoder, '-i', file, '-map', '0:v:0', '-an', '-dn', '-sn', '-map_metadata', '-1',
        '-vf', 'scale=-2:min(540\\,ih):flags=fast_bilinear,format=yuv420p', '-r', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '27', '-g', '15', '-movflags', '+faststart', temp],
        { signal, onProgress: s => onProgress?.(Math.min(1, s / duration)) })
    try {
        await encode()
        await rename(temp, target)
    }
    finally { await rm(temp, { force: true }) }
    return target
}

const MOTION_W = 48, MOTION_H = 27, MOTION_FPS = 4

/** How much the picture changes, one value per second */
export const measureMotion = async (files: string[], signal?: AbortSignal): Promise<MotionSignal> => {
    const values: number[] = []
    for (const file of files) {
        const size = MOTION_W * MOTION_H
        let rest: Buffer = Buffer.alloc(0)
        let previous: Buffer | undefined
        const changes: number[] = []
        await runFfmpeg(['-i', file, '-map', '0:v:0', '-an', '-vf', `fps=${MOTION_FPS},scale=${MOTION_W}:${MOTION_H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], {
            signal,
            onData: chunk => {
                rest = rest.length ? Buffer.concat([rest, chunk]) : chunk
                while (rest.length >= size) {
                    const frame = rest.subarray(0, size)
                    rest = rest.subarray(size)
                    if (previous) {
                        // median of the image rows: a car passing by in front of a waiting bike does not count
                        const rows: number[] = []
                        for (let y = 0; y < MOTION_H; y++) {
                            let sum = 0
                            for (let x = 0; x < MOTION_W; x++) sum += Math.abs(frame[y * MOTION_W + x] - previous[y * MOTION_W + x])
                            rows.push(sum / MOTION_W)
                        }
                        rows.sort((a, b) => a - b)
                        changes.push(rows[Math.floor(MOTION_H * 0.6)])
                    }
                    previous = Buffer.from(frame)
                }
            }
        })
        for (let i = 0; i < changes.length; i += MOTION_FPS) {
            const part = changes.slice(i, i + MOTION_FPS)
            values.push(part.reduce((s, v) => s + v, 0) / part.length)
        }
    }
    return { source: 'image', values }
}
