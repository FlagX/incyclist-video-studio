import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { toGpx } from '../core/gpx'
import { buildRoute, type Fps, type Piece, routeToTrackPoints, toRouteXml } from '../core/route'
import type { RideTrack } from '../core/track'
import type { ExportSettings } from '../core/types'
import { runFfmpeg } from './ffmpeg'
import { readVideoInfo } from './media'

export interface ExportSegment {
    id: string
    title: string
    /** file name without extension */
    base: string
    next?: string
    pieces: Piece[]
    preview: { path: string, time: number }
}

export interface ExportJob {
    dir: string
    fps: Fps
    settings: ExportSettings
    segments: ExportSegment[]
    track: RideTrack
}

export interface ExportProgress { segment: number, step: 'video' | 'finish', progress: number }
export interface ExportedRoute { title: string, xml: string, video: string, preview: string, distance: number, ascent: number, duration: number }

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

const filters = (s: ExportSettings) => [
    ...(s.cropTo16x9 ? ["crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'"] : []),
    `scale=-2:'min(${s.height},ih)':flags=lanczos:out_range=tv`, 'setsar=1', 'format=yuv420p'
]

export const exportSegments = async (job: ExportJob, onProgress: (p: ExportProgress) => void, signal?: AbortSignal): Promise<ExportedRoute[]> => {
    const { fps, settings, track } = job
    const rate = fps.num / fps.den
    // find problems before the video is encoded, that can take hours
    for (const segment of job.segments) {
        try { buildRoute(segment.pieces, track, fps) }
        catch (err) { throw new Error(`"${segment.title}": ${(err as Error).message}`) }
    }
    const encoder = await chooseEncoder(settings, signal)
    await mkdir(job.dir, { recursive: true })
    const temp = path.join(job.dir, `.incyclist-export-${process.pid}-${Date.now()}`)
    await mkdir(temp)
    const results: ExportedRoute[] = []

    try {
        for (const [index, segment] of job.segments.entries()) {
            const total = segment.pieces.reduce((s, p) => s + p.frames, 0)
            const encoded: Piece[] = [], files: string[] = []
            let done = 0

            for (const [i, piece] of segment.pieces.entries()) {
                const file = path.join(temp, `${index}-${i}.mp4`)
                await runFfmpeg(['-y', '-hwaccel', 'auto', '-ss', piece.start.toFixed(4), '-i', piece.path, '-map', '0:v:0', '-an', '-dn', '-sn', '-map_metadata', '-1',
                    '-vf', [`fps=${fps.num}/${fps.den}`, ...filters(settings)].join(','), '-frames:v', String(piece.frames), ...encoder,
                    // short distance between key frames: Incyclist jumps within the video. No B-frames: the pieces are joined without gaps
                    '-g', String(Math.round(rate)), '-bf', '0', '-profile:v', 'high', '-video_track_timescale', String(fps.num), file],
                    { signal, onProgress: s => onProgress({ segment: index, step: 'video', progress: Math.min(1, (done + s * rate) / total) }) })

                // the end of a file can have fewer frames than announced: what counts is what is in the video
                const frames = (await readVideoInfo(file)).video?.frames ?? 0
                if (!frames) continue
                encoded.push({ ...piece, frames })
                files.push(file)
                done += frames
            }
            if (!encoded.length) throw new Error(`No video for "${segment.title}"`)

            onProgress({ segment: index, step: 'finish', progress: 1 })
            const route = buildRoute(encoded, track, fps)
            const list = path.join(temp, `${index}.txt`)
            await writeFile(list, files.map(f => `file '${path.basename(f)}'`).join('\n'))
            const joined = path.join(temp, `${index}.mp4`)
            await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-c', 'copy', '-video_track_timescale', String(fps.num), '-movflags', '+faststart', joined], { signal })

            const preview = `${segment.base}_preview.jpg`
            const picture = path.join(temp, `${index}.jpg`)
            await runFfmpeg(['-y', '-ss', segment.preview.time.toFixed(3), '-i', segment.preview.path, '-map', '0:v:0', '-frames:v', '1',
                '-vf', "crop='min(iw,ih*16/9)':'min(ih,iw*9/16)',scale=768:432:out_range=pc,format=yuvj420p", '-q:v', '3', '-update', '1', picture], { signal })

            const target = (name: string) => path.join(job.dir, name)
            await rename(joined, target(`${segment.base}.mp4`))
            await rename(picture, target(preview))
            await writeFile(target(`${segment.base}.xml`), toRouteXml({
                route, id: segment.id, title: segment.title, base: segment.base, preview, fps, next: segment.next,
                country: settings.country, description: settings.description
            }))
            if (settings.writeGpx) {
                // in a folder of its own: Incyclist would import a GPX file next to the XML as a second route
                await mkdir(target('gpx'), { recursive: true })
                await writeFile(path.join(job.dir, 'gpx', `${segment.base}.gpx`), toGpx(segment.title, routeToTrackPoints(route)))
            }
            for (const f of files) await rm(f, { force: true })
            results.push({
                title: segment.title, xml: target(`${segment.base}.xml`), video: target(`${segment.base}.mp4`), preview: target(preview),
                distance: route.distance, ascent: route.ascent, duration: route.duration
            })
        }
        return results
    }
    finally { await rm(temp, { recursive: true, force: true }) }
}
