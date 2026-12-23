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

export interface SyncState {
    /** added to `Recording.created` for recordings without GPS clock */
    clockOffset: number
    /** manual correction for all recordings */
    nudge: number
    /** manual correction of single recordings, by id */
    adjust: Record<string, number>
}

export interface Interval { t0: number, t1: number }

export interface Cut extends Interval {
    id: string
    source: 'stop' | 'manual'
    enabled: boolean
}

export interface Segment extends Interval {
    /** used as Incyclist route id, must stay the same when a segment is exported again */
    id: string
    name: string
    /** ride time of the frame used as preview image */
    previewT: number
    enabled: boolean
}

export type Correction =
    /** moves the track by east/north metres at `t`, fading out over `radius` seconds */
    | { id: string, kind: 'move', t: number, radius: number, east: number, north: number }
    /** replaces the positions in the range by a straight line */
    | { id: string, kind: 'straight', t0: number, t1: number }
    /** constant gradient in the range (tunnel, bridge) */
    | { id: string, kind: 'ele-linear', t0: number, t1: number }
    /** raises/lowers the middle of the range by `delta` metres */
    | { id: string, kind: 'ele-shift', t0: number, t1: number, delta: number }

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
    height: 720 | 1080 | 1440 | 2160
    quality: 'small' | 'normal' | 'high'
    encoder: 'software' | 'hardware'
    cropTo16x9: boolean
    chain: boolean
    loop: boolean
    country: string
    description: string
    writeGpx: boolean
}

export interface Project {
    version: 1
    videoFiles: string[]
    gpxFile?: string
    sync: SyncState
    track: TrackSettings
    stops: StopSettings
    corrections: Correction[]
    cuts: Cut[]
    segments: Segment[]
    exportSettings: ExportSettings
}

export const defaultProject = (): Project => ({
    version: 1,
    videoFiles: [],
    sync: { clockOffset: 0, nudge: 0, adjust: {} },
    track: { gpsNoise: 3, eleSmoothing: 80, eleSource: 'recorded' },
    stops: { stopSpeed: 3, slowSpeed: 9, minDuration: 3 },
    corrections: [],
    cuts: [],
    segments: [],
    exportSettings: {
        height: 1080, quality: 'normal', encoder: 'software', cropTo16x9: true,
        chain: true, loop: false, country: '', description: '', writeGpx: false
    }
})
