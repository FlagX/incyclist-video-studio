import { readSettings, STANDARD } from './presets'

/**
 * All times named `t` are "ride time": seconds since the epoch, on the clock of the GPS recording.
 * Video-local times (seconds from the start of a recording or file) are always named explicitly.
 */

export interface TrackPoint {
    t: number
    lat: number
    lng: number
    ele?: number
}

/** One file of a recording. GoPro splits long recordings into several files ("chapters"). */
export interface Chapter {
    path: string
    /** start within the recording, seconds */
    start: number
    duration: number
    fps: number
    width: number
    height: number
    codec: string
    /** low resolution file for the editor, if there is one already (GoPro .LRV) */
    lrv?: string
}

/** Motion level of the camera at 1 Hz, from the start of the recording. Only relative values matter. */
export interface MotionSignal {
    source: 'accelerometer' | 'image'
    values: number[]
}

/** Everything filmed between pressing the shutter twice */
export interface Recording {
    id: string
    name: string
    chapters: Chapter[]
    duration: number
    /** creation time as written by the camera: usually *local* time that claims to be UTC */
    created: number
    /** GPS samples of the camera; `t` is the time within the recording */
    gps?: TrackPoint[]
    /** ride time of the first frame, from the GPS clock of the camera */
    gpsStart?: number
    motion?: MotionSignal
}

/** "This picture was taken there", set by the user. Counts more than any automatic synchronisation. */
export interface ReferencePoint {
    recId: string
    /** seconds within the recording */
    at: number
    t: number
}

export interface SyncState {
    /** added to `Recording.created` for recordings without GPS clock */
    clockOffset: number
    /** manual correction for all recordings */
    nudge: number
    /** manual correction of single recordings, by id */
    adjust: Record<string, number>
    /** at most one per recording */
    references: ReferencePoint[]
}

export interface Interval { t0: number, t1: number }

export interface Cut extends Interval {
    id: string
    source: 'stop' | 'manual'
    enabled: boolean
    /** start or end was changed by hand: a new search must not overwrite it */
    edited?: boolean
}

/** A part of a route that can be selected in Incyclist */
export interface RoutePart extends Interval { id: string, name: string }

/** A part of the ride that becomes a video */
export interface Candidate extends Interval {
    /** used as Incyclist route id, must stay the same when it is exported again */
    id: string
    name: string
    /** included in the export */
    enabled: boolean
    /** two letters */
    country: string
    description: string
    /** ride time of the frame used as preview image ... */
    previewT: number
    /** ... unless there is an image file */
    previewImage?: string
    /** id of the candidate that follows as Next-Video */
    next?: string
    parts: RoutePart[]
    /** found automatically and not changed by the user since */
    suggested?: boolean
}

export type Correction =
    /** moves the track by east/north metres at `t`, fading out over `radius` seconds */
    | { id: string, kind: 'move', t: number, radius: number, east: number, north: number }
    /** replaces the positions in the range by a straight line */
    | { id: string, kind: 'straight', t0: number, t1: number }
    /** moves the points along the road until the speed changes evenly from the start to the end */
    | { id: string, kind: 'speed-linear', t0: number, t1: number }
    /** a climb starts/ends at `t`, but the recording has that at `from` */
    | { id: string, kind: 'climb-start' | 'climb-end', t: number, from: number }
    /** constant gradient in the range (tunnel, bridge) */
    | { id: string, kind: 'ele-linear', t0: number, t1: number }
    /** raises/lowers the middle of the range by `delta` metres */
    | { id: string, kind: 'ele-shift', t0: number, t1: number, delta: number }
    /** smooths over `length` metres */
    | { id: string, kind: 'ele-smooth', t0: number, t1: number, length: number }
    /** no gradient above `max` percent, start and end keep their height */
    | { id: string, kind: 'ele-limit', t0: number, t1: number, max: number }

type WithoutId<C> = C extends Correction ? Omit<C, 'id'> : never
export type NewCorrection = WithoutId<Correction>

export type ElevationSource = 'recorded' | 'combined' | 'terrain'

export interface TrackSettings {
    /** expected GPS error in metres: higher values smooth more */
    gpsNoise: number
    /** length of the elevation smoothing in metres */
    eleSmoothing: number
    eleSource: ElevationSource
}

export interface StopSettings {
    /** below this speed (km/h) the bike is considered to be stopped */
    stopSpeed: number
    /** the cut is extended until this speed (km/h) is reached */
    slowSpeed: number
    /** shorter stops (seconds) are ignored */
    minDuration: number
}

export interface ExportSettings {
    codec: 'h264' | 'h265'
    /** 0: as recorded */
    height: 0 | 720 | 1080 | 1440 | 2160
    /** 0: that of the recording, halved until it is 30 at most */
    fps: 0 | 24 | 25 | 30 | 50 | 60
    /** constant quality (`crf`, lower is better), or average `bitrate` in Mbit/s */
    mode: 'quality' | 'bitrate'
    crf: number
    bitrate: number
    /** slower: smaller file with the same quality. Only for the software encoder. */
    speed: 'fast' | 'medium' | 'slow'
    encoder: 'software' | 'hardware'
    cropTo16x9: boolean
}

export type ProblemKind = 'gradient' | 'speed' | 'slow' | 'gps' | 'jump'
export type Solution = 'smooth' | 'limit' | 'constant' | 'linear' | 'cut' | 'marker' | 'keep'

/** What the user has done about a problem */
export interface Decision extends Interval {
    id: string
    kind: ProblemKind
    value: number
    /** one after the other, the last one counts */
    solutions: Solution[]
    /** ids of the corrections and cuts, or keys of the markers that were added */
    created: string[]
}

export interface Project {
    version: 2
    videoFiles: string[]
    gpxFile?: string
    sync: SyncState
    track: TrackSettings
    stops: StopSettings
    corrections: Correction[]
    cuts: Cut[]
    /** Whether a cut is written to the XML, by `Join.key`. Without entry it depends on the distance that is skipped. */
    markers: Record<string, boolean>
    decisions: Decision[]
    candidates: Candidate[]
    exportSettings: ExportSettings
}

export const defaultProject = (): Project => ({
    version: 2,
    videoFiles: [],
    sync: { clockOffset: 0, nudge: 0, adjust: {}, references: [] },
    track: { gpsNoise: 3, eleSmoothing: 80, eleSource: 'recorded' },
    stops: { stopSpeed: 3, slowSpeed: 9, minDuration: 3 },
    corrections: [],
    cuts: [],
    markers: {},
    decisions: [],
    candidates: [],
    exportSettings: STANDARD
})

/** Reads a project file, also those of version 0.1 */
export const readProject = (json: string): Project | undefined => {
    const saved = JSON.parse(json)
    if (![1, 2].includes(saved?.version) || !Array.isArray(saved.videoFiles)) return undefined
    const base = defaultProject()
    const { chain, loop, country = '', description = '' } = saved.exportSettings ?? {}
    const project: Project = { ...base, ...saved, version: 2, sync: { ...base.sync, ...saved.sync }, exportSettings: readSettings(saved.exportSettings) }
    if (saved.version === 1) {
        const old: (Interval & { id: string, name: string, previewT: number, enabled: boolean })[] = saved.segments ?? []
        project.candidates = old.map((s, i) => ({ ...s, country, description, parts: [], next: chain ? old[i + 1]?.id ?? (loop && i ? old[0].id : undefined) : undefined }))
        delete (project as { segments?: unknown }).segments
    }
    return project
}
