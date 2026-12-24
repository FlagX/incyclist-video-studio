import type { ExportSettings } from './types'

export interface Preset { id: string, name: string, settings: ExportSettings }

export const STANDARD: ExportSettings = { codec: 'h264', height: 1080, fps: 0, mode: 'quality', crf: 22, bitrate: 12, speed: 'medium', encoder: 'software', cropTo16x9: true }

/** the names are translated in the user interface */
export const BUILT_IN = {
    standard: STANDARD,
    small: { ...STANDARD, height: 720, crf: 26 },
    high: { ...STANDARD, crf: 18, speed: 'slow' },
    uhd: { ...STANDARD, height: 2160 },
    fast: { ...STANDARD, encoder: 'hardware' },
    h265: { ...STANDARD, codec: 'h265', crf: 25 }
} satisfies Record<string, ExportSettings>

export const HEIGHTS = [0, 720, 1080, 1440, 2160] as const
export const FRAME_RATES = [0, 24, 25, 30, 50, 60] as const
export const CRF_RANGE = [14, 34] as const
export const BITRATE_RANGE = [1, 200] as const

/** up to version 0.2 preview builds */
const OLD_QUALITY: Record<string, number> = { small: 26, normal: 22, high: 18 }

/** Settings from a file: everything that is missing or wrong gets the standard value */
export const readSettings = (raw: any): ExportSettings => {
    const one = <T>(values: readonly T[], value: unknown, fallback: T) => values.includes(value as T) ? value as T : fallback
    const between = ([min, max]: readonly [number, number], value: unknown, fallback: number) => typeof value === 'number' && value >= min && value <= max ? value : fallback
    return {
        codec: one(['h264', 'h265'], raw?.codec, STANDARD.codec), height: one(HEIGHTS, raw?.height, STANDARD.height), fps: one(FRAME_RATES, raw?.fps, STANDARD.fps),
        mode: one(['quality', 'bitrate'], raw?.mode, STANDARD.mode), crf: between(CRF_RANGE, raw?.crf, OLD_QUALITY[raw?.quality] ?? STANDARD.crf), bitrate: between(BITRATE_RANGE, raw?.bitrate, STANDARD.bitrate),
        speed: one(['fast', 'medium', 'slow'], raw?.speed, STANDARD.speed), encoder: one(['software', 'hardware'], raw?.encoder, STANDARD.encoder), cropTo16x9: raw?.cropTo16x9 !== false
    }
}

/** settings without effect do not count */
export const sameSettings = (a: ExportSettings, b: ExportSettings) => {
    const key = (s: ExportSettings) => JSON.stringify([s.codec, s.height, s.fps, s.mode, s.mode === 'quality' ? s.crf : s.bitrate, s.encoder, s.encoder === 'software' && s.speed, s.cropTo16x9])
    return key(a) === key(b)
}

export interface PresetFile { presets: Preset[], defaultId?: string }

export const readPresets = (json: string | undefined): PresetFile => {
    try {
        const raw = JSON.parse(json ?? '{}')
        const presets = (Array.isArray(raw.presets) ? raw.presets : []).filter((p: any) => p?.id && p?.name).map((p: any): Preset => ({ id: String(p.id), name: String(p.name), settings: readSettings(p.settings) }))
        return { presets, defaultId: typeof raw.defaultId === 'string' ? raw.defaultId : undefined }
    }
    catch { return { presets: [] } }
}
