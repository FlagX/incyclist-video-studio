import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildRoute, type Fps, type Piece, pointAtRideTime, toRouteGpx, toRouteXml } from '../core/route'
import type { RideTrack } from '../core/track'
import type { ExportSettings, RoutePart } from '../core/types'
import { runDecoding, runFfmpeg } from './ffmpeg'
import { readVideoInfo } from './media'

export interface ExportItem {
    id: string
    title: string
    /** file name without extension */
    base: string
    country: string
    description: string
    next?: string
    fps: Fps
    pieces: Piece[]
    /** video or image file */
    preview: { path: string, time: number }
    parts: RoutePart[]
}

export interface ExportJob {
    dir: string
    settings: ExportSettings
    items: ExportItem[]
    track: RideTrack
}

export interface ExportProgress { item: number, step: 'video' | 'finish', progress: number }
export interface ExportedRoute { id: string, title: string, xml: string, video: string, preview: string, distance: number, ascent: number, duration: number }

export const exportedFiles = (base: string) => [`${base}.xml`, `${base}.gpx`, `${base}.mp4`, `${base}_preview.jpg`]

const CRF = { small: 26, normal: 22, high: 18 }
const HARDWARE: { args: (q: number) => string[] }[] = [
    { args: q => ['-c:v', 'h264_videotoolbox', '-q:v', String(110 - 2 * q), '-allow_sw', '0'] },
    { args: q => ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(q + 1), '-b:v', '0'] },
    { args: q => ['-c:v', 'h264_qsv', '-global_quality', String(q + 1)] },
    { args: q => ['-c:v', 'h264_amf', '-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q + 2)] }
]

/** first hardware encoder that really works on this computer */
const chooseEncoder = async (settings: ExportSettings, signal?: AbortSignal): Promise<string[]> => {
    const q = CRF[settings.quality]
    if (settings.encoder === 'hardware') {
        for (const { args } of HARDWARE) {
            try {
                await runFfmpeg(['-f', 'lavfi', '-i', 'color=gray:s=1280x720:r=30:d=0.3', '-pix_fmt', 'yuv420p', ...args(q), '-f', 'null', '-'], { signal })
                return args(q)
            }
            catch (err) { if (signal?.aborted) throw err }
        }
    }
    return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(q)]
}

export const PREVIEW_CROP = "crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'"

const filters = (s: ExportSettings) => [
    ...(s.cropTo16x9 ? [PREVIEW_CROP] : []),
    `scale=-2:'min(${s.height},ih)':flags=lanczos:out_range=tv`, 'setsar=1', 'format=yuv420p'
]

export const exportCandidates = async (job: ExportJob, onProgress: (p: ExportProgress) => void, signal?: AbortSignal): Promise<ExportedRoute[]> => {
    const { settings, track } = job
    // find problems before the video is encoded, that can take hours
    for (const item of job.items) {
        try { buildRoute(item.pieces, track, item.fps) }
        catch (err) { throw new Error(`"${item.title}": ${(err as Error).message}`) }
    }
    const encoder = await chooseEncoder(settings, signal)
    await mkdir(job.dir, { recursive: true })
    const temp = path.join(job.dir, `.incyclist-export-${process.pid}-${Date.now()}`)
    await mkdir(temp)
    const results: ExportedRoute[] = []

    try {
        for (const [index, item] of job.items.entries()) {
            const { fps } = item, rate = fps.num / fps.den
            const total = item.pieces.reduce((s, p) => s + p.frames, 0)
            const encoded: Piece[] = [], files: string[] = []
            let done = 0, lostMarker = false

            for (const [i, piece] of item.pieces.entries()) {
                const file = path.join(temp, `${index}-${i}.mp4`)
                await runDecoding(decoder => ['-y', ...decoder, '-ss', piece.start.toFixed(4), '-i', piece.path, '-map', '0:v:0', '-an', '-dn', '-sn', '-map_metadata', '-1',
                    '-vf', [`fps=${fps.num}/${fps.den}`, ...filters(settings)].join(','), '-frames:v', String(piece.frames), ...encoder,
                    // short distance between key frames: Incyclist jumps within the video. No B-frames: the pieces are joined without gaps
                    '-g', String(Math.round(rate)), '-bf', '0', '-profile:v', 'high', '-video_track_timescale', String(fps.num), file],
                    { signal, onProgress: s => onProgress({ item: index, step: 'video', progress: Math.min(1, (done + s * rate) / total) }) })

                // the end of a file can have fewer frames than announced: what counts is what is in the video
                const frames = (await readVideoInfo(file)).video?.frames ?? 0
                if (!frames) { lostMarker ||= !!piece.marker; continue }
                encoded.push({ ...piece, frames, marker: piece.marker || lostMarker })
                lostMarker = false
                files.push(file)
                done += frames
            }
            if (!encoded.length) throw new Error(`No video for "${item.title}"`)

            onProgress({ item: index, step: 'finish', progress: 1 })
            const route = buildRoute(encoded, track, fps)
            const list = path.join(temp, `${index}.txt`)
            await writeFile(list, files.map(f => `file '${path.basename(f)}'`).join('\n'))
            const joined = path.join(temp, `${index}.mp4`)
            await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-c', 'copy', '-video_track_timescale', String(fps.num), '-movflags', '+faststart', joined], { signal })

            const picture = path.join(temp, `${index}.jpg`)
            await runFfmpeg(['-y', '-ss', item.preview.time.toFixed(3), '-i', item.preview.path, '-map', '0:v:0', '-frames:v', '1',
                '-vf', `${PREVIEW_CROP},scale=384:216:flags=lanczos:out_range=pc,format=yuvj420p`, '-q:v', '2', '-update', '1', picture], { signal })

            const [xml, gpx, video, preview] = exportedFiles(item.base).map(name => path.join(job.dir, name))
            await rename(joined, video)
            await rename(picture, preview)
            await writeFile(gpx, toRouteGpx(item.title, route))
            await writeFile(xml, toRouteXml({
                ...item, preview: path.basename(preview),
                parts: item.parts.map(p => ({ name: p.name, start: pointAtRideTime(route, p.t0).distance, end: pointAtRideTime(route, p.t1).distance })).filter(p => p.end > p.start)
            }, route, fps))
            for (const f of files) await rm(f, { force: true })
            results.push({ id: item.id, title: item.title, xml, video, preview, distance: route.distance, ascent: route.ascent, duration: route.duration })
        }
        return results
    }
    finally { await rm(temp, { recursive: true, force: true }) }
}
