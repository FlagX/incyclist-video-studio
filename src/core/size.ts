import type { ExportSettings } from './types'

/** Mbit/s that x264 needs for a GoPro on a bike at 1080p30 and CRF 22: 22 GB for 70 minutes */
const REFERENCE = 42, REFERENCE_CRF = 22
/** the size depends strongly on the footage: a quiet road in the shade needs much less than a forest in the sun */
const LOW = 0.5, HIGH = 1.3

export interface SizeRange { low: number, high: number }
export interface VideoSize { width: number, height: number, fps: number, seconds: number }

/** Bytes of a video that is `source` before scaling */
export const estimateSize = (s: ExportSettings, source: VideoSize): SizeRange => {
    if (s.mode === 'bitrate') { const bytes = s.bitrate * 1e6 / 8 * source.seconds; return { low: bytes * 0.9, high: bytes * 1.1 } }
    const height = s.height ? Math.min(s.height, source.height) : source.height
    const aspect = s.cropTo16x9 ? 16 / 9 : source.width / source.height
    // more pixels and more frames look more alike: they need less than twice the data
    const pixels = (height * height * aspect / (1920 * 1080)) ** 0.8, frames = (source.fps / 30) ** 0.6
    // 6 steps of CRF are half the size. H.265 has another scale: with 3 more it looks the same and needs about two thirds
    const quality = 2 ** ((REFERENCE_CRF - (s.codec === 'h265' ? s.crf - 3 : s.crf)) / 6) * (s.codec === 'h265' ? 0.65 : 1)
    const bytes = REFERENCE * 1e6 / 8 * pixels * frames * quality * source.seconds
    return { low: bytes * LOW, high: bytes * HIGH }
}

export const sumSizes = (list: SizeRange[]): SizeRange => ({ low: list.reduce((s, r) => s + r.low, 0), high: list.reduce((s, r) => s + r.high, 0) })

/** While a video is being joined, its pieces are there as well */
export const neededSpace = (list: SizeRange[]): number => sumSizes(list).high + Math.max(0, ...list.map(r => r.high))

/** What is left, as soon as that can be said. `elapsed` in seconds, `done` from 0 to 1. */
export const remainingSeconds = (elapsed: number, done: number): number | undefined =>
    elapsed >= 15 && done >= 0.02 ? elapsed / done * (1 - done) : undefined

/** All videos together, from what has been written so far */
export const projectedSize = (bytes: number, done: number): number | undefined => done >= 0.05 && bytes > 0 ? bytes / done : undefined
