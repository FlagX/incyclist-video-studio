import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildRoute, type Fps, type Piece, pointAtRideTime, toRouteGpx, toRouteXml } from '../core/route'
import type { RideTrack } from '../core/track'
import type { ExportSettings, RoutePart } from '../core/types'
import { CancelledError, runDecoding, runFfmpeg } from './ffmpeg'
import { readVideoInfo } from './media'
import { PREVIEW_CROP, previewPicture } from './picture'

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

export interface ExportProgress {
    item: number
    step: 'video' | 'finish'
    /** of this video, 0 to 1 */
    progress: number
    /** of all videos, 0 to 1 */
    overall: number
    /** size of all videos so far */
    bytes: number
}
export interface ExportedRoute { id: string, title: string, xml: string, video: string, preview: string, distance: number, ascent: number, duration: number }

export const exportedFiles = (base: string) => [`${base}.xml`, `${base}.gpx`, `${base}.mp4`, `${base}_preview.jpg`]

type EncoderArgs = (s: ExportSettings) => string[]
const rate = (s: ExportSettings) => ['-b:v', `${s.bitrate}M`, '-maxrate', `${s.bitrate * 1.5}M`, '-bufsize', `${s.bitrate * 2}M`]
/** hvc1: players of Apple and Chromium do not accept the default tag of ffmpeg */
const format = (s: ExportSettings) => s.codec === 'h265' ? ['-profile:v', 'main', '-tag:v', 'hvc1'] : ['-profile:v', 'high']
const name = (s: ExportSettings) => s.codec === 'h265' ? 'hevc' : 'h264'

const HARDWARE: EncoderArgs[] = [
    s => ['-c:v', `${name(s)}_videotoolbox`, ...(s.mode === 'bitrate' ? rate(s) : ['-q:v', String(110 - 2 * s.crf)]), '-allow_sw', '0'],
    s => ['-c:v', `${name(s)}_nvenc`, '-preset', 'p5', '-rc', 'vbr', ...(s.mode === 'bitrate' ? rate(s) : ['-cq', String(s.crf + 1), '-b:v', '0'])],
    s => ['-c:v', `${name(s)}_qsv`, ...(s.mode === 'bitrate' ? rate(s) : ['-global_quality', String(s.crf + 1)])],
    s => ['-c:v', `${name(s)}_amf`, ...(s.mode === 'bitrate' ? ['-rc', 'vbr_peak', ...rate(s)] : ['-rc', 'cqp', '-qp_i', String(s.crf), '-qp_p', String(s.crf + 2)])]
]
const software: EncoderArgs = s => ['-c:v', s.codec === 'h265' ? 'libx265' : 'libx264', '-preset', s.speed, ...(s.mode === 'bitrate' ? rate(s) : ['-crf', String(s.crf)]),
    ...(s.codec === 'h265' ? ['-x265-params', 'log-level=error:open-gop=0'] : [])]

/** first hardware encoder that really works on this computer */
const chooseEncoder = async (settings: ExportSettings, signal?: AbortSignal): Promise<string[]> => {
    if (settings.encoder === 'hardware') {
        for (const encoder of HARDWARE) {
            const args = [...encoder(settings), ...format(settings)]
            try {
                await runFfmpeg(['-f', 'lavfi', '-i', 'color=gray:s=1280x720:r=30:d=0.3', '-pix_fmt', 'yuv420p', ...args, '-f', 'null', '-'], { signal, stallTimeout: 15_000 })
                return args
            }
            catch (err) { if (signal?.aborted) throw err }
        }
    }
    return [...software(settings), ...format(settings)]
}

const filters = (s: ExportSettings) => [
    ...(s.cropTo16x9 ? [PREVIEW_CROP] : []),
    `scale=-2:'${s.height ? `min(${s.height},ih)` : 'trunc(ih/2)*2'}':flags=lanczos:out_range=tv`, 'setsar=1', 'format=yuv420p'
]

export const exportCandidates = async (job: ExportJob, onProgress: (p: ExportProgress) => void, signal?: AbortSignal): Promise<ExportedRoute[]> => {
    const { settings, track } = job
    // find problems before the video is encoded, that can take hours
    for (const item of job.items) {
        try { buildRoute(item.pieces, track, item.fps) }
        catch (err) { throw new Error(`"${item.title}": ${(err as Error).message}`) }
    }
    // the preview images as well: an image file can be missing or damaged
    const pictures: Buffer[] = []
    for (const item of job.items) {
        try { pictures.push(await previewPicture(item.preview.path, item.preview.time, signal)) }
        catch (err) { throw signal?.aborted ? new CancelledError() : new Error(`"${item.title}": ${(err as Error).message}`) }
    }
    const encoder = await chooseEncoder(settings, signal)
    await mkdir(job.dir, { recursive: true })
    const temp = path.join(job.dir, `.incyclist-export-${process.pid}-${Date.now()}`)
    await mkdir(temp)
    const results: ExportedRoute[] = []

    try {
        const frames = (item: ExportItem) => item.pieces.reduce((s, p) => s + p.frames, 0)
        const all = job.items.reduce((s, item) => s + frames(item), 0)
        let before = 0, bytes = 0
        for (const [index, item] of job.items.entries()) {
            const { fps } = item, frameRate = fps.num / fps.den
            const total = frames(item)
            const encoded: Piece[] = [], files: string[] = []
            let done = 0, lostMarker = false

            for (const [i, piece] of item.pieces.entries()) {
                const file = path.join(temp, `${index}-${i}.mp4`)
                const codec = (await readVideoInfo(piece.path)).video?.codec
                await runDecoding(codec, decoder => ['-y', ...decoder, '-ss', piece.start.toFixed(4), '-i', piece.path, '-map', '0:v:0', '-an', '-dn', '-sn', '-map_metadata', '-1',
                    '-vf', [`fps=${fps.num}/${fps.den}`, ...filters(settings)].join(','), '-frames:v', String(piece.frames), ...encoder,
                    // short distance between key frames: Incyclist jumps within the video. No B-frames: the pieces are joined without gaps
                    '-g', String(Math.round(frameRate)), '-bf', '0', '-video_track_timescale', String(fps.num), file],
                    { signal, onProgress: (s, size) => {
                        const progress = Math.min(1, (done + s * frameRate) / total)
                        onProgress({ item: index, step: 'video', progress, overall: (before + progress * total) / all, bytes: bytes + size })
                    } })
                bytes += (await stat(file)).size

                // the end of a file can have fewer frames than announced: what counts is what is in the video
                const frames = (await readVideoInfo(file)).video?.frames ?? 0
                if (!frames) { lostMarker ||= !!piece.marker; continue }
                encoded.push({ ...piece, frames, marker: piece.marker || lostMarker })
                lostMarker = false
                files.push(file)
                done += frames
            }
            if (!encoded.length) throw new Error(`No video for "${item.title}"`)

            before += total
            onProgress({ item: index, step: 'finish', progress: 1, overall: before / all, bytes })
            const route = buildRoute(encoded, track, fps)
            const list = path.join(temp, `${index}.txt`)
            await writeFile(list, files.map(f => `file '${path.basename(f)}'`).join('\n'))
            const joined = path.join(temp, `${index}.mp4`)
            await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-c', 'copy', '-video_track_timescale', String(fps.num), '-movflags', '+faststart', joined], { signal })

            const [xml, gpx, video, preview] = exportedFiles(item.base).map(name => path.join(job.dir, name))
            await rename(joined, video)
            await writeFile(preview, pictures[index])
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
